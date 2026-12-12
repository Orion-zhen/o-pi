import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { assistant, call, source } from "../../../../../helpers/transcript-fixtures.ts";

const user = { role: "user", content: "检查文件", timestamp: 1 } as const;
const render = useChatFixture();

describe("流式历史分组", () => {
	it("上下文压缩只影响当前回复，结束后保留两轮正文", async () => {
		const initial = source({ messages: [user, assistant([{ type: "text", text: "上一轮" }], "stop"),
			{ ...user, timestamp: 200 }, assistant([{ type: "text", text: "本轮完成" }], "stop")] });
		await render(createElement(Transcript, { source: initial }));
		await render(createElement(Transcript, { source: { ...initial, compacting: { kind: "compaction", retry: null } } }));
		const replies = document.querySelectorAll(".assistant-reply");
		expect(replies[0]?.querySelector(".reply-breathing")).toBeNull();
		expect(replies[1]?.querySelector(".reply-breathing")?.getAttribute("aria-label")).toBe("正在压缩上下文");
		await render(createElement(Transcript, { source: initial }));
		expect(document.querySelector('.reply-breathing:not([aria-hidden="true"])')).toBeNull();
		expect([...document.querySelectorAll(".reply-answer article")].map((node) => node.textContent)).toEqual(["上一轮", "本轮完成"]);
	});

	it("下一轮正文流式更新时，上一轮中止的工具保持展开", async () => {
		const initial = source({ messages: [user, assistant([call], "aborted"), { ...user, content: "下一轮", timestamp: 200 }], streaming: true });
		await render(createElement(Transcript, { source: initial }));
		await clickButton(".reply-activity > .disclosure-trigger");
		await clickButton(".activity-summary");
		for (const text of ["继续", "继续检查"]) {
			const streamingMessage = assistant([{ type: "text", text }], "pending");
			await render(createElement(Transcript, { source: { ...initial, streamingMessage } }));
			expect(document.querySelector(".reply-answer article")?.textContent).toBe(text);
			const summary = document.querySelector(".activity-summary");
			expect(summary?.textContent).toContain("已停止");
			expect(summary?.getAttribute("aria-expanded")).toBe("true");
		}
	});
});
