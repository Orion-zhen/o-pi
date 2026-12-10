import { expect, it } from "vitest";
import type { SubagentCompletedResult, SubagentToolResult } from "../../../../src/harness/subagent/types.ts";
import { cardText, toolCard } from "../tool-card.ts";

const pending = { content: [{ type: "text", text: "Subagent pending" }],
	details: { agent: "scout", task: "inspect renderer", runId: "run-1", warnings: [], status: "pending" } } satisfies SubagentToolResult;
const run = {
	...pending.details, status: "running" as const, durationMs: 10,
	currentTool: "read src/main.ts", sessionFile: "/test/subagent-runs/project/run-1.jsonl",
};
const output = "Findings from the inspected file. " + "The file was reviewed. ".repeat(80).trimEnd();
const done: SubagentCompletedResult = { ...run, status: "completed", exitCode: 0, output,
	usage: { input: 10, output: 5 } };
const completed: SubagentToolResult = {
	content: [{ type: "text", text: output }],
	details: done,
};

it("subagent 卡片从启动显示到实时活动，完成后只展示一次最终回答", () => {
	const card = toolCard("subagent", pending.details);
	card.updateResult({ ...pending, isError: false }, true);
	const starting = cardText(card);
	expect(starting.match(/scout/g)).toHaveLength(1);
	expect(starting).toContain("inspect renderer");
	card.setExpanded(true);
	card.updateResult({ content: [], details: run, isError: false }, true);
	expect(cardText(card)).toContain("src/main.ts");
	card.updateResult({ ...completed, isError: false });
	const final = cardText(card);
	expect(final).toContain(run.sessionFile);
	expect(final.match(/Findings from the inspected file\./g)).toHaveLength(1);
});

it("子代理不存在时显示执行器抛出的错误，不留下启动卡片", () => {
	const starting = { ...pending, details: { ...pending.details, agent: "missing", task: "inspect" } };
	const card = toolCard("subagent", starting.details);
	card.updateResult({ ...starting, isError: false }, true);
	const message = 'Unknown profile "missing". Available profiles: scout.';
	card.updateResult({ content: [{ type: "text", text: message }], isError: true });
	expect(cardText(card)).toBe(message);
});
