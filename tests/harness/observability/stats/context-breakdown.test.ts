import type { SessionEntry } from "../../../../src/harness/session/history/types.ts";
import type { ToolInfo } from "../../../../src/harness/tools/discovery/directory.ts";
import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { countTextTokens } from "../../../../src/harness/context/token-counter.ts";
import { buildContextBreakdown } from "../../../../src/harness/observability/stats/context-breakdown.ts";
import { assistantToolCall, toolResult, userMessage } from "./message-fixtures.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../../../src/harness/context/skills/types.ts";

describe("stats context breakdown", () => {
	it("把 system、tools、project、history、tool output 和 delta 拆成估算项", async () => {
		const branchEntries: SessionEntry[] = [
			entry("1", userMessage("older user message")),
			entry("2", assistantToolCall("read", { path: "src/a.ts" }, "assistant text")),
			entry("3", toolResult("read", "tool output text", false)),
			entry("4", userMessage("latest user input")),
		];

		const projectContext = '<project_context>\n<file path="AGENTS.md">\nProject rules\n</file>\n</project_context>';
		const stats = await buildContextBreakdown({
			model: undefined,
			usage: { tokens: 1000, contextWindow: 4000, percent: 25 },
			systemPrompt: `<tool_policy>Use tools</tool_policy>\n${projectContext}\n<subagents>\n- scout: inspect\n</subagents>`,
			contextFiles: [{ path: "AGENTS.md", content: "Project rules" }],
			activeTools: ["read"],
			allTools: [toolInfo("read", "Read file contents", { path: { type: "string", description: "File path to read" } })],
			branchEntries,
		});

		expect(stats.confidence).toBe("mixed");
		expect(stats.totalTokens).toBe(1000);
		expect(stats.remainingTokens).toBe(3000);
		expect(stats.items.map((item) => item.id)).toContain("tool_definitions");
		expect(stats.items.find((item) => item.id === "project_context")?.tokens).toBe((await countTextTokens(projectContext)).tokens);
		expect(stats.items.map((item) => item.id)).toContain("conversation_history");
		expect(stats.items.map((item) => item.id)).toContain("tool_outputs");
		expect(stats.items.map((item) => item.id)).toContain("current_user");
		expect(stats.items.at(-1)?.id).toBe("unknown_delta");
	});

	it.each([
		{ tokens: null, percent: null },
		{ tokens: 0, percent: 0 },
	])("区分压缩后的未知占比和已知零占比：$percent", async ({ tokens, percent }) => {
		const stats = await buildContextBreakdown({
			model: undefined, usage: tokens === null ? { tokens, percent: null, contextWindow: 4000 } : { tokens, percent: 0, contextWindow: 4000 },
			systemPrompt: "system", contextFiles: [], activeTools: [], allTools: [], branchEntries: [],
		});
		expect(stats.contextWindow).toBe(4000);
		if (percent === null) expect(stats).not.toHaveProperty("percent");
		else expect(stats.percent).toBe(0);
	});

	it("native tool definitions 使用 active ToolInfo，且不从 system prompt 扣减", async () => {
		const systemPrompt = "System prompt mentions available tools by short snippet.";
		const stats = await buildContextBreakdown({
			model: undefined,
			usage: undefined,
			systemPrompt,
			contextFiles: [],
			activeTools: ["read"],
			allTools: [
				toolInfo("read", "Read file contents from disk and return structured text chunks", {
					path: { type: "string", description: "Absolute or relative file path" },
					offset: { type: "number", description: "Line offset" },
					limit: { type: "number", description: "Maximum lines to read" },
				}),
			],
			branchEntries: [],
		});

		const system = stats.items.find((item) => item.id === "system");
		const tools = stats.items.find((item) => item.id === "tool_definitions");

		expect(system?.tokens).toBe((await countTextTokens(systemPrompt)).tokens);
		expect(tools?.note).toBe("1 active tools");
		expect(tools?.tokens).toBeGreaterThan(0);
		expect(stats.confidence).toBe("estimated");
		expect(stats.totalTokens).toBe((system?.tokens ?? 0) + (tools?.tokens ?? 0));
	});

	it("手动加载的技能只计入 skills，不重复计入对话历史", async () => {
		const stats = await buildContextBreakdown({
			model: undefined,
			usage: undefined,
			systemPrompt: "system",
			contextFiles: [],
			allTools: [],
			activeTools: [],
			branchEntries: [skillMessage("1", "<invoked_skill root=\"skill://demo\"/>\n\ndemo body"), entry("2", userMessage("first"))],
		});
		const skill = stats.items.find((item) => item.id === "skills");
		expect(skill?.tokens).toBeGreaterThan(0);
		expect(skill?.note).toBe("1 manual disclosures");
		const history = stats.items.find((item) => item.id === "conversation_history");
		expect(history).toBeUndefined();
		expect(stats.items.find((item) => item.id === "current_user")?.tokens).toBeGreaterThan(0);
	});

});

function entry(id: string, message: Message): SessionEntry {
	return { type: "message", id, parentId: id === "1" ? null : String(Number(id) - 1), timestamp: "2026-07-05T00:00:00.000Z", message };
}

function skillMessage(id: string, content: string): SessionEntry {
	return {
		type: "custom_message",
		id,
		parentId: id === "1" ? null : String(Number(id) - 1),
		timestamp: "2026-07-05T00:00:00.000Z",
		customType: SKILL_CONTEXT_MESSAGE,
		content,
		display: true,
	};
}

function toolInfo(name: string, description: string, properties: Record<string, unknown>): ToolInfo {
	return {
		name,
		exposure: "direct",
		description,
		parameters: {
			type: "object",
			properties,
			required: Object.keys(properties),
			additionalProperties: false,
		},
		sourceInfo: { path: `<builtin:${name}>`, source: "builtin", scope: "temporary", origin: "top-level" },
	};
}
