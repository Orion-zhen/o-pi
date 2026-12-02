import path from "node:path";
import { expect, it, vi } from "vitest";
import { theme } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { pendingSubagentResult } from "../../../../src/harness/subagent/executor.ts";
import { formatResultForContext } from "../../../../src/harness/subagent/output.ts";
import type { SubagentCompletedResult, SubagentRunningResult, SubagentToolResult } from "../../../../src/harness/subagent/types.ts";
import { createSubagentCommandProgressAdapter } from "../../../../src/tui/chat/subagent/adapter.ts";
import { renderSubagentCommandEntry } from "../../../../src/tui/chat/subagent/renderer.ts";
import { cardText, toolCard } from "../tool-card.ts";

const pending = pendingSubagentResult([{ agent: "scout", task: "inspect renderer" }]);
const run: SubagentRunningResult = {
	...pending.details.tasks[0], mode: "parallel", runId: "run-1", status: "running", attempts: 1,
	contextMode: "isolated", source: "user", cwd: process.cwd(), tools: ["read"], durationMs: 10,
	usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, contextTokens: 15, turns: 1 },
	output: "", events: [{ type: "tool", name: "read", args: { path: "src/main.ts" }, status: "running" }],
};
const saved = path.join(".pi", "subagents", "runs", run.runId, "scout-1.md");
const output = "Findings from the inspected file. " + "The file was reviewed. ".repeat(20).trimEnd();
const done: SubagentCompletedResult = { ...run, status: "completed", exitCode: 0, output, outputFile: path.resolve(saved),
	events: [{ type: "tool", name: "read", args: { path: "src/main.ts" }, status: "completed" }, { type: "text", text: output }] };
const completed: SubagentToolResult = {
	content: [{ type: "text", text: formatResultForContext(done, 32) }],
	details: { ...pending.details, runId: run.runId, results: [done] },
};

it("subagent 卡片从启动显示到实时活动，完成后只展示一次最终回答", () => {
	const card = toolCard("subagent", { tasks: pending.details.tasks });
	card.updateResult({ ...pending, isError: false }, true);
	const starting = cardText(card);
	expect(starting.match(/scout/g)).toHaveLength(1);
	expect(starting).toContain("inspect renderer");
	card.setExpanded(true);
	card.updateResult({ content: [], details: { ...pending.details, runId: run.runId, results: [run] }, isError: false }, true);
	expect(cardText(card)).toContain("src/main.ts");
	card.updateResult({ ...completed, isError: false });
	const final = cardText(card);
	expect(final).toContain(saved);
	expect(final.match(/Findings from the inspected file\./g)).toHaveLength(1);
	expect(final).not.toContain("too much output");
});

it("链首的 {previous} 展开为空时，摘要跟随任务状态", () => {
	const chain = pendingSubagentResult([{ agent: "scout", task: "{previous}" }]);
	const card = toolCard("subagent", { tasks: chain.details.tasks });
	const running = { ...run, mode: chain.details.mode, task: "" };
	card.updateResult({ content: [], details: { ...chain.details, results: [running] }, isError: false }, true);
	expect(cardText(card).split("\n").at(-1)?.trim()).toBe("running");
	card.updateResult({ ...completed, details: { ...chain.details, results: [{ ...done, mode: chain.details.mode, task: "" }] }, isError: false });
	expect(cardText(card).split("\n").at(-1)?.trim()).toBe("success");
});

it("子代理不存在时显示执行器抛出的错误，不留下启动卡片", () => {
	const starting = pendingSubagentResult([{ agent: "missing", task: "inspect" }]);
	const card = toolCard("subagent", { tasks: starting.details.tasks });
	card.updateResult({ ...starting, isError: false }, true);
	const message = 'Unknown agent "missing". Available agents: scout.';
	card.updateResult({ content: [{ type: "text", text: message }], isError: true });
	expect(cardText(card)).toBe(message);
});

it("/run 完成后移除临时进度组件，可从保存的条目查看结果", () => {
	const setWidget = vi.fn();
	const adapter = createSubagentCommandProgressAdapter({ getToolsExpanded: () => true, setWidget });
	adapter.onProgress({ phase: "starting", result: pending });
	const key = setWidget.mock.calls[0]?.[0];
	expect(setWidget).toHaveBeenCalledWith(expect.any(String), expect.any(Function));
	adapter.onProgress({ phase: "completed", result: completed });
	adapter.dispose();
	expect(setWidget).toHaveBeenLastCalledWith(key, undefined);
	const entry = renderSubagentCommandEntry(completed, true, theme);
	if (!entry) throw new Error("Missing /run result");
	expect(cardText(entry)).toContain("Findings from the inspected file.");
});
