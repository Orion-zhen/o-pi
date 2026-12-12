import { describe, expect, it } from "vitest";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { createElement } from "react";
import { renderWithMemory } from "../../../../helpers/render.ts";
import { parseHTML } from "linkedom";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import type { TextContent, UserMessage } from "@earendil-works/pi-ai";
import { transcriptReplies } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-replies.ts";
import { assistant, call, result, source, emptyTranscriptProps } from "../../../../helpers/transcript-fixtures.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../../../../../src/harness/context/skills/types.ts";

const user: UserMessage = { role: "user", content: "检查项目", timestamp: 1 };
const text = (value: string): TextContent => ({ type: "text", text: value });
const phase = (value: string, phase: "commentary" | "final_answer"): TextContent => ({
	...text(value), textSignature: JSON.stringify({ v: 1, id: `msg-${phase}`, phase }),
});
const thinking = { type: "thinking", thinking: "检查文件边界" } as const;
const manualSkill = {
	role: "custom", customType: SKILL_CONTEXT_MESSAGE, content: '<invoked_skill root="skill://development"/>\n\n先检查任务范围。', display: true, timestamp: 200,
	details: { name: "development", root: "skill://development", contentHash: "hash", scope: "user", loadedBy: "manual", deduplicated: false, chars: 8 },
} as const;
const replies = (value: ReturnType<typeof source>) => transcriptReplies(value, new Set()).filter((row) => row.kind === "reply").map(row => ({ ...row,
	answer: row.items.filter(item => item.kind === "text" && item.answer),
	process: row.items.filter(item => !(item.kind === "text" && item.answer)),
}));

describe("回复末尾活动标记", () => {
	it.each([
		["等待首个事件", source({ messages: [user], streaming: true })],
		["生成工具参数", source({ messages: [user], streamingMessage: assistant([call]), streaming: true })],
		["工具已完成但模型尚未继续输出", source({ messages: [user, assistant([call]), result], streaming: true })],
		["流式正文", source({ messages: [user], streamingMessage: assistant([text("回答中")], "pending"), streaming: true })],
		["重试间隙", source({ messages: [user, assistant([], "error")], retrying: true })],
	])("%s 时在回复末尾显示活动标记", (_, snapshot) => {
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
		const reply = document.querySelector(".assistant-reply");
		const indicator = reply?.querySelector('[role="status"]');
		expect(indicator).not.toBeNull();
		expect(reply?.lastElementChild).toBe(indicator);
		expect(indicator?.getAttribute("aria-label")).toBe("正在处理");
		expect(indicator?.textContent).toBe("正在处理");
	});

	it("压缩期间复用活动标记，仅当前回复显示压缩提示", () => {
		const snapshot = source({ messages: [user, assistant([text("上一轮")], "stop"),
			{ ...user, timestamp: 200 }, assistant([text("本轮完成")], "stop")], compacting: { kind: "compaction", retry: null } });
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
		const indicators = document.querySelectorAll(".reply-breathing");
		expect(indicators).toHaveLength(1);
		expect(indicators[0]?.getAttribute("aria-label")).toBe("正在压缩上下文");
		expect(indicators[0]?.textContent).toBe("正在压缩上下文");
		expect(document.querySelector(".reply-answer")?.textContent).toContain("上一轮");
		expect(document.querySelectorAll(".reply-answer")[1]?.textContent).toContain("本轮完成");
	});

	it("分支总结重试时保留尝试次数，区分等待和请求中", () => {
		const status = (retryAt: number | null) => {
			const snapshot = source({ messages: [user, assistant([text("完成")], "stop")],
				compacting: { kind: "branchSummary", retry: { attempt: 2, maxAttempts: 3, retryAt } } });
			const doc = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
			return doc.querySelector(".reply-breathing")?.textContent;
		};
		expect(status(Date.now() + 8000)).toMatch(/分支总结失败，\d+ 秒后重试 · 2\/3/);
		expect(status(null)).toBe("正在重新总结分支 · 2/3");
	});

	it.each(["stop", "aborted", "error"] as const)("结束状态 %s 不保留活动标记", (reason) => {
		const snapshot = source({ messages: [user, assistant([text("回复")], reason)] });
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
		expect(document.querySelector(".reply-breathing")).toBeNull();
	});
});

describe("整轮处理过程折叠", () => {
	it.each([
		{ isError: false, status: "completed", state: "completed" },
		{ isError: true, status: "failed", state: "failed" },
		{ isError: true, status: "aborted", state: "stopped" },
	])("并行工具等待历史交接时显示 $state 和耗时", ({ isError, status, state }) => {
		const snapshot = source({ messages: [user, assistant([call])], streaming: true,
			liveTools: [{ toolCallId: call.id, toolName: call.name, args: call.arguments,
				output: { preview: projectToolOutput("read", { content: [{ type: "text", text: "工具结果" }], details: { status } }) },
				completion: { isError, durationMs: 12 } }],
		});
		expect(replies(snapshot)[0]?.process.filter((item) => item.kind === "tool")).toMatchObject([
			{ tool: { id: call.id, state, durationMs: 12, output: snapshot.liveTools[0]?.output } },
		]);
	});

	it("嵌套调用附着父工具，完成后从 SDK 记录恢复而不伪造工具结果", () => {
		const parent = { ...call, name: "codemode", id: "code-1" };
		const pending = replies(source({ messages: [user, assistant([parent])], streaming: true,
			liveTools: [{ toolCallId: parent.id, toolName: parent.name, args: parent.arguments, output: undefined,
				nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", arguments: { path: "a.ts" }, status: "unfinished" }] } }],
		}));
		expect(pending[0]?.process.filter((item) => item.kind === "tool")).toMatchObject([
			{ tool: { id: "code-1", nestedCalls: { calls: [{ id: "code-1/1", name: "read", status: "unfinished" }] } } },
		]);
		const history = source({ messages: [user, assistant([parent]), {
			...result, toolCallId: "code-1", toolName: "codemode",
			nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", status: "error", error: "File not found", durationMs: 12 }] },
		}, assistant([text("完成")], "stop")] });
		expect(replies(history)[0]?.process.filter((item) => item.kind === "tool")).toMatchObject([
			{ tool: { nestedCalls: { complete: false, calls: [{ status: "error" }] } } },
		]);
	});

	it("扩展消息分隔调用和结果时，历史与当前分组仍只展示一个已完成工具", () => {
		const snapshot = source({ messages: [user, assistant([call]), manualSkill, result, assistant([text("完成")], "stop")] });
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
		const reads = [...document.querySelectorAll(".activity-summary")].filter((summary) => summary.textContent.includes("读取"));
		expect(reads).toHaveLength(1);
		expect(reads[0]?.textContent).toContain("完成");
	});
	it("裁剪后立即标记过程和思考工具折叠栏，恢复后移除标记", () => {
		const second = { ...call, id: "read-2" };
		const secondResult = { ...result, toolCallId: second.id };
		const snapshot = source({ messages: [user,
			assistant([text("先检查"), thinking, call, second]), result, secondResult,
			assistant([text("检查完成")], "stop"),
		] });
		const render = (prunedToolCallIds: ReadonlySet<string>) => parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps,
			source: snapshot, prunedToolCallIds, clear: () => {},
		}))).document;
		const pruned = render(new Set([call.id, second.id]));
		expect(pruned.querySelectorAll(".reply-activity .pruned-text-active")).toHaveLength(2);
		const restored = render(new Set());
		expect(restored.querySelector(".reply-pruned-label")).toBeNull();
		expect(restored.querySelector(".pruned-text-active")).toBeNull();
	});

	it("完成后收起过程正文与活动，最终报告保持展开", () => {
		const second = { ...call, id: "read-2" };
		const third = { ...call, id: "read-3" };
		const snapshot = source({ messages: [user,
			assistant([text("先检查组件"), thinking, call]), result,
			assistant([thinking, text(" \n\t"), second]), { ...result, toolCallId: second.id },
			assistant([text("\n"), thinking, text("接下来检查样式"), third]), { ...result, toolCallId: third.id },
			assistant([thinking, text("检查完成"), text("没有发现问题"), text("\n\t")], "stop"),
		] });
		const rows = replies(snapshot);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ state: "completed", answer: [{ text: "检查完成" }, { text: "没有发现问题" }] });
		expect(rows[0]?.process.filter((item) => item.kind === "text").map((item) => item.text)).toEqual(["先检查组件", "接下来检查样式"]);
		expect(rows[0]?.process.filter((item) => item.kind === "tool")).toHaveLength(3);
		expect(rows[0]?.process.filter((item) => item.kind === "thinking")).toHaveLength(4);
		expect(rows[0]?.answer).toHaveLength(2);
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear: () => {} }))).document;
		expect(document.querySelector(".assistant-reply > .reply-content")?.getAttribute("data-state")).toBe("closed");
		expect([...document.querySelectorAll(".reply-process-section .reply-body")].map((body) => body.querySelector("article .streaming-markdown > p")?.textContent))
			.toEqual(["先检查组件", "接下来检查样式"]);
		expect(document.querySelectorAll(".reply-activity .reply-body")).toHaveLength(0);
		expect([...document.querySelectorAll(".reply-activity .reply-counts")].map((counts) => counts.textContent))
			.toEqual(["3 段思考 · 2 次工具调用", "1 段思考 · 1 次工具调用"]);
		expect([...document.querySelectorAll(".reply-activity")].every((activity) => activity.getAttribute("data-state") === "closed")).toBe(true);
		expect(document.querySelectorAll(".reply-body > .message-identity")).toHaveLength(3);
		expect(document.querySelectorAll('.reply-process-section [aria-label="本条消息统计"]')).toHaveLength(2);
		expect([...document.querySelectorAll(".reply-answer article .streaming-markdown > p")].map((paragraph) => paragraph.textContent))
			.toEqual(["检查完成", "没有发现问题"]);
	});

	it("阶段标记区分同一条消息中的 commentary 和 final_answer", () => {
		const reply = assistant([phase("已经找到原因", "commentary"), phase("最终报告", "final_answer")], "stop");
		const rows = replies(source({ messages: [user, reply] }));
		expect(rows[0]?.process).toMatchObject([{ kind: "text", text: "已经找到原因" }]);
		expect(rows[0]?.answer).toMatchObject([{ text: "最终报告" }]);
		const live = replies(source({ messages: [user], streamingMessage: reply, streaming: true }));
		expect(live[0]).toMatchObject({ state: "running" });
	});

	it("流式正文出现时仅折叠前面的思考和工具，后续工具不隐藏中途正文", () => {
		const snapshot = source({ messages: [user, assistant([thinking, text(" \n"), call]), result],
			streamingMessage: assistant([thinking, text("\n\t")], "pending"), streaming: true });
		const blank = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear: () => {} }))).document;
		expect(replies(snapshot)[0]?.answer).toEqual([]);
		expect(blank.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(blank.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("open");
		expect(blank.querySelectorAll(".assistant-reply .reply-body, .assistant-reply .message-identity")).toHaveLength(0);
		const live = assistant([thinking, text("我先检查")], "pending");
		const streaming = replies(source({ messages: [user], streamingMessage: live, streaming: true }));
		expect(streaming[0]).toMatchObject({ answer: [{ text: "我先检查" }] });
		const merged = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps,
			source: source({ messages: [user], streamingMessage: live, streaming: true }), clear: () => {},
		}))).document;
		expect(merged.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(merged.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("closed");
		expect(merged.querySelector(".reply-answer")?.textContent).toContain("我先检查");
		const calling = replies(source({ messages: [user], streamingMessage: assistant([...live.content, call]), streaming: true }));
		expect(calling[0]).toMatchObject({ key: streaming[0]?.key, answer: [] });
		expect(calling[0]?.process).toContainEqual(expect.objectContaining({ kind: "text", text: "我先检查" }));
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps,
			source: source({ messages: [user], streamingMessage: assistant([...live.content, call]), streaming: true }), clear: () => {},
		}))).document;
		expect(document.querySelector(".assistant-reply > .reply-content")?.getAttribute("data-state")).toBe("open");
		expect([...document.querySelectorAll(".reply-activity")].map((activity) => activity.getAttribute("data-state"))).toEqual(["closed", "open"]);
		expect(document.querySelector(".reply-process-section .reply-body article .streaming-markdown > p")?.textContent).toBe("我先检查");
		const completed = replies(source({ messages: [user, assistant([...live.content, call]), result, assistant([text("最终报告")], "stop")] }));
		expect(completed[0]).toMatchObject({ key: streaming[0]?.key, answer: [{ text: "最终报告" }] });
	});

	it("整轮结束才折叠外层，旧字符串签名仍能显示", () => {
		const reply = assistant([{ ...text("最终正文"), textSignature: "msg_legacy" }], "stop");
		expect(replies(source({ messages: [user], streamingMessage: reply, streaming: true }))[0]?.state).toBe("running");
		expect(replies(source({ messages: [user, reply], streaming: true }))[0]?.state).toBe("running");
		expect(replies(source({ messages: [user, reply] }))[0]?.state).toBe("completed");
	});

	it("每条用户消息独立分组，只有最后一组处于生成中", () => {
		const rows = replies(source({ messages: [user, assistant([text("第一份回复")], "stop"),
			{ ...user, content: "继续检查", timestamp: 2 }], streamingMessage: assistant([thinking], "pending"), streaming: true }));
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({ state: "completed" });
		expect(rows[1]).toMatchObject({ state: "running", answer: [] });
		expect(rows[0]?.key).not.toBe(rows[1]?.key);
	});

	it.each([false, true])("引导接续结束追踪，不把工具返回错误（%s）当成阶段失败", (isError) => {
		const messages = [user, assistant([thinking, text("先检查"), call]), { ...result, isError }];
		const running = replies(source({ messages, streaming: true }));
		expect(running[0]).toMatchObject({ state: "running" });
		const nextUser = { ...user, content: "只检查样式", timestamp: 2 };
		const continued = replies(source({ messages: [...messages, nextUser], streaming: true }));
		expect(continued).toHaveLength(2);
		expect(continued[0]).toMatchObject({ key: running[0]?.key, state: "continued", answer: [] });
		expect(continued[1]).toMatchObject({ state: "running" });
		const history = replies(source({ messages: [...messages, nextUser, assistant([text("检查完成")], "stop")] }));
		expect(history.map((row) => row.state)).toEqual(["continued", "completed"]);
	});

	it("模型返回空消息后追加用户消息，仍保留未完成状态", () => {
		const rows = replies(source({ messages: [user, assistant([call]), result, assistant([], "stop"),
			{ ...user, content: "继续", timestamp: 2 }], streaming: true }));
		expect(rows[0]).toMatchObject({ state: "incomplete" });
	});

	it("连续引导不生成空的历史过程，只有最后一个阶段需要追踪", () => {
		const rows = transcriptReplies(source({ messages: [user, assistant([thinking, call]), result,
			{ ...user, content: "先检查样式", timestamp: 2 }, { ...user, content: "不要改代码", timestamp: 3 }], streaming: true }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message", "reply"]);
		expect(rows.filter((row) => row.kind === "reply").map((row) => row.state)).toEqual(["continued", "running"]);
	});

	it("仅有中途说明的正常阶段也能接续，不提升为最终正文", () => {
		const rows = replies(source({ messages: [user, assistant([phase("继续检查", "commentary")], "stop"),
			{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
		expect(rows[0]).toMatchObject({ state: "continued", answer: [] });
	});

	it.each(["aborted", "error", "length"] as const)("后续用户消息不会掩盖 %s 状态", (stopReason) => {
		const rows = replies(source({ messages: [user, assistant([thinking, text("部分正文")], stopReason),
			{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
		expect(rows[0]).toMatchObject({ state: stopReason === "aborted" ? "stopped" : stopReason === "error" ? "failed" : "incomplete", answer: [{ text: "部分正文" }] });
	});

	it("缺失或中止的工具结果不因后续用户消息而被标为正常接续", () => {
		for (const results of [[], [{ ...result, isError: true, details: { status: "aborted" } }]]) {
			const rows = replies(source({ messages: [user, assistant([call]), ...results,
				{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
			expect(rows[0]).toMatchObject({ state: "incomplete" });
		}
	});

	it.each(["aborted", "error", "length"] as const)("%s 时保留部分正文并明确标注状态，不冒充完成", (stopReason) => {
		const message = { ...assistant([thinking, text("已生成的部分")], stopReason), errorMessage: "任务没有正常完成" };
		const row = replies(source({ messages: [user, message] }))[0];
		expect(row).toMatchObject({ state: stopReason === "aborted" ? "stopped" : stopReason === "error" ? "failed" : "incomplete", answer: [{ text: "已生成的部分" }], error: "任务没有正常完成" });
		expect(row?.process.some((item) => item.kind === "error")).toBe(false);
	});

	it("重试期间不把失败的片段当最终回复，恢复后将旧错误归入过程", () => {
		const failed = { ...assistant([text("失败前的部分")], "error"), errorMessage: "暂时不可用" };
		const retrying = replies(source({ messages: [user, failed], retrying: true }));
		expect(retrying[0]).toMatchObject({ state: "running", retrying: true, answer: [] });
		const completed = replies(source({ messages: [user, failed, assistant([text("重试完成")], "stop")] }));
		expect(completed[0]).toMatchObject({ key: retrying[0]?.key, state: "completed", error: undefined });
		expect(completed[0]?.process).toContainEqual(expect.objectContaining({ kind: "error", text: "暂时不可用" }));
	});

	it("没有最终正文时不提升旧说明，孤立工具结果仍可查看", () => {
		const noFinal = replies(source({ messages: [user, assistant([text("开始检查"), call]), result, assistant([], "stop")] }));
		expect(noFinal[0]).toMatchObject({ state: "incomplete", answer: [] });
		const orphan = replies(source({ messages: [result] }));
		expect(orphan[0]?.process).toMatchObject([{ kind: "tool", tool: { output: { preview: { content: result.content, details: result.details } } } }]);
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps,
			source: source({ messages: [result] }), clear: () => {},
		}))).document;
		expect(document.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(document.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("closed");
	});

	it("仅有 commentary 的回复不会被标为最终报告", () => {
		expect(replies(source({ messages: [user, assistant([phase("仍在检查", "commentary")], "stop")] }))[0])
			.toMatchObject({ state: "incomplete", answer: [], process: [{ text: "仍在检查" }] });
	});

	it("分支总结重试时保留尝试次数，区分等待和请求中", () => {
		const status = (retryAt: number | null) => {
			const snapshot = source({ messages: [user, assistant([text("完成")], "stop")],
				compacting: { kind: "branchSummary", retry: { attempt: 2, maxAttempts: 3, retryAt } } });
			const doc = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps, source: snapshot, clear() {} }))).document;
			return doc.querySelector(".reply-breathing")?.textContent;
		};
		expect(status(Date.now() + 8000)).toMatch(/分支总结失败，\d+ 秒后重试 · 2\/3/);
		expect(status(null)).toBe("正在重新总结分支 · 2/3");
	});

	it.each(["stop", "aborted", "error"] as const)("手动加载技能独立于上一轮 %s 回复，保留原回复状态和内容", (stopReason) => {
		const history = [user, assistant([text("上一轮回复")], stopReason)];
		const before = transcriptReplies(source({ messages: history }), new Set());
		const after = transcriptReplies(source({ messages: [...history, manualSkill] }), new Set());
		expect(after.slice(0, 2)).toEqual(before);
		expect(after[2]).toMatchObject({ kind: "message", messageIndex: 2, message: manualSkill });
	});

	it("上一轮完成后手动加载，再开始下一轮，技能卡片保持在两轮之间", () => {
		const snapshot = source({ messages: [user, assistant([text("上一轮完成")], "stop"), manualSkill,
			{ ...user, content: "下一轮任务", timestamp: 300 }], streamingMessage: assistant([text("下一轮回复")], "pending"), streaming: true });
		const rows = transcriptReplies(snapshot, new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message", "reply"]);
		expect(rows[1]).toMatchObject({ state: "completed", process: { count: 0 }, messageIndices: [1] });
		expect(rows[4]).toMatchObject({ state: "running", process: { count: 0 }, messageIndices: [4] });
		const document = parseHTML(renderWithMemory(createElement(Transcript, { ...emptyTranscriptProps,
			source: snapshot, entryIds: ["user-1", "reply-1", "skill-1", "user-2", "reply-2"], clear() {},
		}))).document;
		expect(document.querySelectorAll(".assistant-reply .skill-message")).toHaveLength(0);
		expect(document.querySelector(".transcript-row > .skill-message")?.getAttribute("data-entry-id")).toBe("skill-1");
	});

	it("连续手动加载分别显示，重复加载也不生成或修改模型回复", () => {
		const duplicate = { ...manualSkill, timestamp: 201, content: '<invoked_skill root="skill://development"/>', details: { ...manualSkill.details, deduplicated: true, chars: 0 } };
		const rows = transcriptReplies(source({ messages: [user, assistant([text("任务完成")], "stop"), manualSkill, duplicate] }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message"]);
		expect(rows[1]).toMatchObject({ state: "completed", process: { count: 0 }, messageIndices: [1] });
		expect(rows.slice(2)).toMatchObject([{ message: manualSkill }, { message: duplicate }]);
	});

	it("用户 Shell 和压缩摘要不折入上一份模型回复", () => {
		const rows = transcriptReplies(source({ messages: [
			{ role: "compactionSummary", summary: "历史摘要", tokensBefore: 1000, timestamp: 0 }, user,
			assistant([text("报告")], "stop"),
			{ role: "bashExecution", command: "pwd", output: "/workspace", exitCode: 0, cancelled: false, truncated: false, timestamp: 200 },
		] }), new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "message", "reply", "message"]);
	});

});
