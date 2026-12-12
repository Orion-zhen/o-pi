import { describe, expect, it } from "vitest";
import { projectToolOutput } from "../../../../../../src/gui/shared/messages/tool-output.ts";
import { createElement } from "react";
import { useChatFixture } from "../../../../helpers/render.ts";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import type { TextContent, UserMessage } from "@earendil-works/pi-ai";
import { transcriptReplies } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript-replies.ts";
import { assistant, call, result, shell, source } from "../../../../helpers/transcript-fixtures.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../../../../../src/harness/context/skills/types.ts";

const mount = useChatFixture();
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
const replies = (value: ReturnType<typeof source>) => transcriptReplies(value, new Set()).filter((row) => row.kind === "reply");

describe("回复末尾活动标记", () => {
	it.each([
		["等待首个事件", source({ messages: [user], streaming: true })],
		["生成工具参数", source({ messages: [user], streamingMessage: assistant([call], "pending"), streaming: true })],
		["工具已完成但模型尚未继续输出", source({ messages: [user, assistant([call]), result], streaming: true })],
		["流式正文", source({ messages: [user], streamingMessage: assistant([text("回答中")], "pending"), streaming: true })],
		["重试间隙", source({ messages: [user, assistant([], "error")], retrying: true })],
	])("%s 时在回复末尾显示活动标记", async (_, snapshot) => {
		await mount(createElement(Transcript, { source: snapshot }));
		const reply = document.querySelector(".assistant-reply");
		const indicator = reply?.querySelector('[role="status"]');
		expect(indicator).not.toBeNull();
		expect(reply?.lastElementChild).toBe(indicator);
		expect(indicator?.getAttribute("aria-label")).toBe("正在处理");
		expect(indicator?.textContent).toBe("正在处理");
	});

	it("分支总结重试时保留尝试次数，区分等待和请求中", async () => {
		const status = async (retryAt: number | null) => {
			const snapshot = source({ messages: [user, assistant([text("完成")], "stop")],
				compacting: { kind: "branchSummary", retry: { attempt: 2, maxAttempts: 3, retryAt } } });
			await mount(createElement(Transcript, { source: snapshot }));
			return document.querySelector(".reply-breathing")?.textContent;
		};
		expect(await status(Date.now() + 8000)).toMatch(/分支总结失败，\d+ 秒后重试 · 2\/3/);
		expect(await status(null)).toBe("正在重新总结分支 · 2/3");
	});

	it.each(["stop", "aborted", "error"] as const)("结束状态 %s 不保留活动标记", async (reason) => {
		const snapshot = source({ messages: [user, assistant([text("回复")], reason)] });
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-breathing")).toBeNull();
	});
});

describe("整轮处理过程折叠", () => {
	it.each([false, true])("并行读取时先完成的结果立即显示状态和耗时（失败 %s）", (isError) => {
		const second = { ...call, id: "read-2", arguments: { path: "other.ts" } };
		const output = { preview: projectToolOutput("read", isError ? { content: [text("File not found")] } : result, isError) };
		const snapshot = source({ messages: [user, assistant([call, second])], streaming: true,
			liveTools: [{ toolCallId: call.id, output: undefined }, { toolCallId: second.id, output, completion: { isError, durationMs: 12 } }],
		});
		expect(replies(snapshot)[0]?.items).toMatchObject([
			{ tool: { id: call.id, state: "running" } },
			{ tool: { id: second.id, state: isError ? "failed" : "completed", durationMs: 12, output } },
		]);
	});

	it("嵌套调用附着父工具，完成后从 SDK 记录恢复而不伪造工具结果", () => {
		const parent = { type: "toolCall", name: "codemode", id: "code-1", arguments: { code: 'await tools.read({path: "a.ts"})' } } as const;
		const pending = replies(source({ messages: [user, assistant([parent])], streaming: true,
			liveTools: [{ toolCallId: parent.id, output: undefined,
				nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", arguments: { path: "a.ts" }, status: "unfinished" }] } }],
		}));
		expect(pending[0]?.items).toMatchObject([
			{ tool: { id: "code-1", nestedCalls: { calls: [{ id: "code-1/1", name: "read", status: "unfinished" }] } } },
		]);
		const history = source({ messages: [user, assistant([parent]), {
			...result, toolCallId: "code-1", toolName: "codemode",
			nestedCalls: { complete: false, calls: [{ id: "code-1/1", name: "read", status: "error", error: "File not found", durationMs: 12 }] },
		}, assistant([text("完成")], "stop")] });
		expect(replies(history)[0]?.items.filter((item) => item.kind === "tool")).toMatchObject([
			{ tool: { nestedCalls: { complete: false, calls: [{ status: "error" }] } } },
		]);
	});

	it("导入的历史消息分隔调用和结果时，历史与当前分组仍只展示一个已完成工具", async () => {
		const snapshot = source({ messages: [user, assistant([call]), manualSkill, result, assistant([text("完成")], "stop")] });
		await mount(createElement(Transcript, { source: snapshot }));
		const reads = [...document.querySelectorAll(".activity-summary")].filter((summary) => summary.textContent.includes("读取"));
		expect(reads).toHaveLength(1);
		expect(reads[0]?.textContent).toContain("完成");
	});

	it("裁剪后立即标记过程和思考工具折叠栏，恢复后移除标记", async () => {
		const second = { ...call, id: "read-2" };
		const secondResult = { ...result, toolCallId: second.id };
		const snapshot = source({ messages: [user,
			assistant([text("先检查"), thinking, call, second]), result, secondResult,
			assistant([text("检查完成")], "stop"),
		] });
		await mount(createElement(Transcript, { source: snapshot, prunedToolCallIds: new Set([call.id, second.id]) }));
		expect(document.querySelector(".reply-pruned-label")?.textContent).toBe("已裁剪");
		expect(document.querySelectorAll(".reply-activity .pruned-text-active")).toHaveLength(2);
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-pruned-label, .pruned-text-active")).toBeNull();
	});

	it("完成后收起过程正文与活动，最终报告保持展开", async () => {
		const second = { ...call, id: "read-2" };
		const third = { ...call, id: "read-3" };
		const snapshot = source({ messages: [user,
			assistant([text("先检查组件"), thinking, call]), result,
			assistant([thinking, text(" \n\t"), second]), { ...result, toolCallId: second.id },
			assistant([text("\n"), thinking, text("接下来检查样式"), third]), { ...result, toolCallId: third.id },
			assistant([thinking, text("检查完成"), text("没有发现问题"), text("\n\t")], "stop"),
		] });
		await mount(createElement(Transcript, { source: snapshot }));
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
		expect(rows[0]?.items).toMatchObject([
			{ kind: "text", text: "已经找到原因", answer: false },
			{ kind: "text", text: "最终报告", answer: true },
		]);
	});

	it("流式正文出现时仅折叠前面的思考和工具，后续工具不隐藏中途正文", async () => {
		const snapshot = source({ messages: [user], streamingMessage: assistant([thinking], "pending"), streaming: true });
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(document.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("open");
		expect(document.querySelectorAll(".assistant-reply .reply-body, .assistant-reply .message-identity")).toHaveLength(0);
		const live = assistant([thinking, text("我先检查")], "pending");
		await mount(createElement(Transcript, {
			source: source({ messages: [user], streamingMessage: live, streaming: true }),
		}));
		expect(document.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(document.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("closed");
		expect(document.querySelector(".reply-answer")?.textContent).toContain("我先检查");
		await mount(createElement(Transcript, {
			source: source({ messages: [user], streamingMessage: assistant([...live.content, call], "pending"), streaming: true }),
		}));
		expect(document.querySelector(".assistant-reply > .reply-content")?.getAttribute("data-state")).toBe("open");
		expect([...document.querySelectorAll(".reply-activity")].map((activity) => activity.getAttribute("data-state"))).toEqual(["closed", "open"]);
		expect(document.querySelector(".reply-process-section .reply-body article .streaming-markdown > p")?.textContent).toBe("我先检查");
		const completed = replies(source({ messages: [user, assistant([...live.content, call]), result, assistant([text("最终报告")], "stop")] }));
		expect(completed[0]?.lastAnswer?.text).toBe("最终报告");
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
		expect(rows[1]).toMatchObject({ state: "running", lastAnswer: undefined });
		expect(rows[0]?.key).not.toBe(rows[1]?.key);
	});

	it.each([false, true])("引导接续结束追踪，不把工具返回错误（%s）当成阶段失败", (isError) => {
		const messages = [user, assistant([thinking, text("先检查"), call]), { ...result, isError }];
		const running = replies(source({ messages, streaming: true }));
		expect(running[0]).toMatchObject({ state: "running" });
		const nextUser = { ...user, content: "只检查样式", timestamp: 2 };
		const continued = replies(source({ messages: [...messages, nextUser], streaming: true }));
		expect(continued).toHaveLength(2);
		expect(continued[0]).toMatchObject({ key: running[0]?.key, state: "continued", lastAnswer: undefined });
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
		expect(rows[0]).toMatchObject({ state: "continued", lastAnswer: undefined });
	});

	it.each([
		["aborted", "stopped"],
		["error", "failed"],
		["length", "incomplete"],
	] as const)("后续提问不掩盖 %s 状态和已生成的部分正文", (reason, state) => {
		const message = { ...assistant([thinking, text("部分正文")], reason), ...(reason === "error" && { errorMessage: "连接中断" }) };
		const [previous] = replies(source({ messages: [user, message, { ...user, content: "继续", timestamp: 200 }], streaming: true }));
		expect(previous).toMatchObject({ state, lastAnswer: { text: "部分正文" }, error: message.errorMessage });
		expect(previous?.items.some((item) => item.kind === "error")).toBe(false);
	});

	it("缺失或中止的工具结果不因后续用户消息而被标为正常接续", () => {
		const aborted = { ...result, toolCallId: shell.id, toolName: shell.name, isError: true, details: { status: "aborted" } };
		for (const results of [[], [aborted]]) {
			const rows = replies(source({ messages: [user, assistant([shell]), ...results,
				{ ...user, content: "换个方向", timestamp: 2 }], streaming: true }));
			expect(rows[0]).toMatchObject({ state: "incomplete" });
		}
	});

	it("重试期间不把失败的片段当最终回复，恢复后将旧错误归入过程", () => {
		const failed = { ...assistant([text("失败前的部分")], "error"), errorMessage: "暂时不可用" };
		const retrying = replies(source({ messages: [user, failed], retrying: true }));
		expect(retrying[0]).toMatchObject({ state: "running", retrying: true, lastAnswer: undefined });
		const completed = replies(source({ messages: [user, failed, assistant([text("重试完成")], "stop")] }));
		expect(completed[0]).toMatchObject({ key: retrying[0]?.key, state: "completed", error: undefined });
		expect(completed[0]?.items).toContainEqual(expect.objectContaining({ kind: "error", text: "暂时不可用" }));
	});

	it("历史记录只有工具结果时仍可展开查看", async () => {
		await mount(createElement(Transcript, {
			source: source({ messages: [result] }),
		}));
		expect(document.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(document.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("closed");
	});

	it("仅有 commentary 的回复不会被标为最终报告", () => {
		expect(replies(source({ messages: [user, assistant([phase("仍在检查", "commentary")], "stop")] }))[0])
			.toMatchObject({ state: "incomplete", lastAnswer: undefined, items: [{ text: "仍在检查", answer: false }] });
	});

	it("上一轮完成后手动加载，再开始下一轮，技能卡片保持在两轮之间", async () => {
		const snapshot = source({ messages: [user, assistant([text("上一轮完成")], "stop"), manualSkill,
			{ ...user, content: "下一轮任务", timestamp: 300 }], streamingMessage: assistant([text("下一轮回复")], "pending"), streaming: true });
		const rows = transcriptReplies(snapshot, new Set());
		expect(rows.map((row) => row.kind)).toEqual(["message", "reply", "message", "message", "reply"]);
		expect(rows[1]).toMatchObject({ state: "completed", process: { count: 0 }, messageIndices: [1] });
		expect(rows[4]).toMatchObject({ state: "running", process: { count: 0 }, messageIndices: [4] });
		await mount(createElement(Transcript, {
			source: snapshot, entryIds: ["user-1", "reply-1", "skill-1", "user-2", "reply-2"],
		}));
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
