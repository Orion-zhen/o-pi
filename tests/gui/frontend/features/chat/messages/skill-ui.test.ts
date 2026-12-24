import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { SKILL_CONTEXT_MESSAGE, type SkillLoadDetails } from "../../../../../../src/harness/context/skills/types.ts";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";
import { assistant, source } from "../../../../../helpers/transcript-fixtures.ts";

const body = "# 检查任务\n\n先收集证据，再修改代码。";
const header = '<invoked_skill root="skill://debugging"/>';
const details: SkillLoadDetails = {
	name: "debugging", root: "skill://debugging", contentHash: "test-hash", scope: "user", loadedBy: "agent", deduplicated: false, chars: body.length,
};
const call = { type: "toolCall", id: "skill-1", name: "skill", arguments: { name: details.name } } as const;
const result: ToolResultMessage<SkillLoadDetails> = {
	role: "toolResult", toolCallId: call.id, toolName: "skill", isError: false, timestamp: 101,
	content: [{ type: "text", text: `${header}\n\n${body}` }], details,
};
const render = useChatFixture();

describe("技能语义展示", () => {
	it.each(["manual", "agent"] as const)("%s 加载后折叠正文，展开时显示来源和 Markdown", async (loadedBy) => {
		const messages = loadedBy === "manual" ? [{
			role: "custom" as const, customType: SKILL_CONTEXT_MESSAGE, display: true, timestamp: 100,
			content: `${header}\n\n${body}`, details: { ...details, loadedBy },
		}] : [assistant([call]), result];
		await render(createElement(Transcript, { source: source({ messages, streaming: loadedBy === "agent" }) }));
		expect(document.querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("false");
		expect(document.querySelector(".skill-body")).toBeNull();
		await clickButton(".activity-summary");
		expect(document.querySelector(".skill-metadata")?.textContent).toContain(details.root);
		expect(document.querySelector(".skill-body h1")?.textContent).toBe("检查任务");
		expect(document.body.textContent).not.toContain("invoked_skill");
		expect(document.body.textContent).not.toContain(details.contentHash);
	});

	it("加载时显示请求的技能名，展开后离开再返回仍可阅读正文", async () => {
		const request = assistant([call]);
		await render(createElement(Transcript, { source: source({ messages: [request], streaming: true,
			liveTools: [{ toolCallId: call.id, output: undefined }] }) }));
		expect(document.querySelector(".activity-summary")?.textContent).toContain(details.name);
		await clickButton(".activity-summary");
		await render(null);
		await render(createElement(Transcript, { source: source({ messages: [request, result], streaming: true }) }));
		expect(document.querySelector(".activity-summary")?.getAttribute("aria-expanded")).toBe("true");
		expect(document.querySelector(".skill-body h1")?.textContent).toBe("检查任务");
	});

	it("无法识别的历史技能消息仍显示原文", async () => {
		await render(createElement(Transcript, { source: source({ messages: [{
			role: "custom", customType: SKILL_CONTEXT_MESSAGE, display: true,
			timestamp: 100, content: "旧记录的正文", details: { name: "old-skill" },
		}] }) }));
		expect(document.querySelector(".skill-activity")).toBeNull();
		expect(document.body.textContent).toContain("旧记录的正文");
	});

	it("加载失败时直接显示错误", async () => {
		await render(createElement(Transcript, { source: source({ streaming: true, messages: [assistant([call]), {
			...result, isError: true, content: [{ type: "text", text: '<error tool="skill">skill not found</error>' }],
			details: { status: "failed", error: { code: "SKILL_NOT_FOUND", message: "skill not found" } },
		}] }) }));
		expect(document.querySelector(".activity-state")?.textContent).toContain("加载失败");
		expect(document.querySelector(".activity-error")?.textContent).toBe("skill not found");
	});

	it.each([false, true])("完成后折叠在最外层摘要仅显示技能数量（含过程文字：%s）", async (commentary) => {
		await render(createElement(Transcript, { source: source({ messages: [
			assistant([...(commentary ? [{ type: "text" as const, text: "先加载技能" }] : []), call]), result,
			assistant([{ type: "text", text: "任务已完成" }], "stop"),
		] }) }));
		const summary = document.querySelector(".assistant-reply button[aria-expanded]");
		expect(summary?.getAttribute("aria-expanded")).toBe("false");
		expect(summary?.textContent).toContain("1 个技能");
	});
});
