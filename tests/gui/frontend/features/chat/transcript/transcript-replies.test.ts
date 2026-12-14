import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { transcriptReplies } from "../../../../../../src/client/chat/replies.ts";
import { assistant, call, manualSkill, result, source, text, thinking, user } from "../../../../../helpers/transcript-fixtures.ts";

const mount = useChatFixture();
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
	it("导入的历史消息分隔调用和结果时，历史与当前分组仍只展示一个已完成工具", async () => {
		const snapshot = source({ messages: [user, assistant([call]), manualSkill, result, assistant([text("完成")], "stop")] });
		await mount(createElement(Transcript, { source: snapshot }));
		expect(document.querySelector(".reply-activity .activity-summary")).toBeNull();
		await clickButton(".reply-activity > .disclosure-trigger");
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

	it("历史记录只有工具结果时仍可展开查看", async () => {
		await mount(createElement(Transcript, {
			source: source({ messages: [result] }),
		}));
		expect(document.querySelectorAll(".reply-process")).toHaveLength(1);
		expect(document.querySelector(".reply-activity")?.getAttribute("data-state")).toBe("closed");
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
});
