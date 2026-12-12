import { createElement } from "react";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { describe, expect, it } from "vitest";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import type { TranscriptSource } from "../../../../../../src/harness/runtime/presentation/transcript/transcript-items.ts";
import { assistant, call, result, source } from "../../../../../helpers/transcript-fixtures.ts";

const renderRoot = useChatFixture();
const user = { role: "user", content: "检查项目", timestamp: 1 } as const;
const completed = {
	...assistant([{ type: "text", text: "已检查组件" }, call]),
	opiPerformance: { bodyTps: { 0: 2 }, ttftWithThinkingMs: 100, ttftWithoutThinkingMs: 100 },
};
const initial = source({ messages: [user, completed, result], streaming: true });
function render(source: TranscriptSource, entryIds = ["user", "checked", "result"], prunedToolCallIds = new Set<string>()) {
	return renderRoot(createElement(Transcript, { source, entryIds, prunedToolCallIds }));
}

describe("当前轮次中的稳定内容", () => {
	it("正文独立结算，但统计栏仍等待消息结束且不增加正文速度行", async () => {
		const message = assistant([{ type: "text", text: "第一段" }], "pending");
		await render(source({ messages: [user], streaming: true, streamingMessage: message }));
		expect(document.querySelector(".reply-metrics")).toBeNull();

		const firstEnded = { ...message,
			opiPerformance: { bodyTps: { 0: 10 }, ttftWithThinkingMs: 100, ttftWithoutThinkingMs: 100 } };
		await render(source({ messages: [user], streaming: true, streamingMessage: firstEnded }));
		expect(document.body.textContent).not.toContain("速度");

		const next = { ...firstEnded, content: [...message.content, { type: "text", text: "第二段" } as const, call] };
		await render(source({ messages: [user], streaming: true, streamingMessage: next }));
		expect(document.querySelector(".reply-metrics")).toBeNull();

		const ended = { ...next, opiPerformance: { ...next.opiPerformance, bodyTps: { 0: 10, 1: 20 } } };
		await render(source({ messages: [user], streaming: true, streamingMessage: ended }));
		expect(document.body.textContent).not.toContain("速度");
		await render(source({ messages: [user, { ...ended, stopReason: "toolUse" }], streaming: true }));
		expect(document.querySelectorAll(".reply-metrics")).toHaveLength(1);
		expect(document.querySelector(".reply-metrics")?.textContent).toContain("速度 20.0 tok/s");
	});

	it("消息结束后显示用量，工具执行失败后更新状态和错误", async () => {
		const message = assistant([{ type: "text", text: "检查组件" }, call], "pending");
		await render(source({ messages: [user], streaming: true, streamingMessage: message }));
		expect(document.querySelector(".reply-metrics")).toBeNull();
		const ended = { ...message, stopReason: "toolUse" as const, usage: { ...message.usage, output: 42, totalTokens: 43 },
			opiPerformance: { bodyTps: { 0: 2 }, ttftWithThinkingMs: 100, ttftWithoutThinkingMs: 100 } };
		await render(source({ messages: [user, ended], streaming: true,
			liveTools: [{ toolCallId: call.id, output: undefined }] }));
		expect(document.querySelector(".reply-metrics")?.textContent).toContain("输出 42");
		expect(document.querySelector(".activity-summary")?.textContent).toContain("执行中");
		await render(source({ messages: [user, ended, { ...result, isError: true,
			content: [{ type: "text", text: "读取失败" }], details: { error: { code: "FAILED", message: "读取失败" } } }], streaming: true }));
		expect(document.querySelector(".activity-error")?.textContent).toBe("读取失败");
		expect(document.querySelector(".activity-summary")?.textContent).toContain("执行失败");
		expect(document.querySelector(".reply-counts")?.textContent).toContain("1 次失败");
	});

	it("追加消息和裁剪工具结果后，已完成正文的速度与工具展开状态保持不变", async () => {
		await render(initial);
		expect(document.querySelector('[data-entry-id="checked"]')?.closest(".reply-body")
			?.querySelector(".reply-metrics")?.textContent).toContain("速度 2.0 tok/s");
		await clickButton(".activity-summary");
		const summary = document.querySelector(".activity-summary");
		const output = document.querySelector(".activity-body pre");
		expect(output?.textContent).toContain("file content");
		const updated = { ...initial,
			messages: [...initial.messages, assistant([{ type: "text", text: "新说明" }, { ...call, id: "next" }])] };
		await render(updated, ["user", "checked", "result", "next-entry"], new Set([call.id]));
		expect(document.querySelector('.reply-body [data-entry-id="checked"] .streaming-markdown > p')?.textContent).toBe("已检查组件");
		const metrics = document.querySelector('[data-entry-id="checked"]')?.closest(".reply-body")?.querySelector(".reply-metrics");
		expect(metrics?.textContent).toContain("速度 2.0 tok/s");
		expect(metrics?.textContent).toContain("输出");
		expect(document.querySelector(".pruned-text-active")).not.toBeNull();
		expect(document.querySelector(".activity-summary")).toBe(summary);
		expect(summary?.getAttribute("aria-expanded")).toBe("true");
		expect(document.querySelector(".activity-body pre")).toBe(output);
	});
});
