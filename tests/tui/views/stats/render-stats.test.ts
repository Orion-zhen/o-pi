import path from "node:path";
import { ProcessTerminal, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { openScrollViewer } from "../../../../src/tui/components/scroll-viewer.ts";
import { renderStats } from "../../../../src/tui/views/stats/render-stats.ts";
import { dialogUi, renderReport } from "../../../helpers/tui-dialog.ts";
import type { StatsSnapshot } from "../../../../src/harness/stats/types.ts";

const showStats = ({ ui }: { ui: ReturnType<typeof dialogUi> }, data: StatsSnapshot) =>
	openScrollViewer(ui, { bodyRowsRatio: 0.8, fillBody: true, overlayOptions: { width: "90%", minWidth: 80 } }, width => renderStats(data, width));
const render = (data: StatsSnapshot, width: number) => renderReport(width, ui => showStats({ ui }, data));

describe("stats renderer", () => {
	it("会话费用区分本地估算和服务商实际计费", async () => {
		const data = snapshot();
		const estimated = (await render(data, 100)).join("\n");
		expect(estimated).toContain("total ~$0.084");
		expect(estimated).toContain("last ~$0.006");
		data.usage.costFromProvider = true;
		data.usage.lastCostFromProvider = true;
		const billed = (await render(data, 100)).join("\n");
		expect(billed).toContain("total $0.084");
		expect(billed).toContain("last $0.006");
	});

	it("在末页增高终端后重新限制滚动位置，内容不足时补满面板", async () => {
		const terminal = new ProcessTerminal();
		const height = vi.spyOn(terminal, "rows", "get").mockReturnValue(8);
		const ui = dialogUi(viewer => {
			expect(viewer.render(100)[1]).toContain("Stats");
			viewer.handleInput?.("\x1b[F");
			const lastPage = viewer.render(100);
			expect(lastPage).toHaveLength(6);
			expect(lastPage.join("\n")).not.toContain("Stats");
			expect(lastPage.at(-2)).toContain("read 14");
			height.mockReturnValue(100);
			const taller = viewer.render(100).map(stripTerminalSequences);
			expect(taller).toHaveLength(80);
			expect(taller[1]).toContain("Stats");
			expect(taller.at(-2)).toMatch(/^│\s+│$/u);
			viewer.handleInput?.("q");
		}, terminal);
		await showStats({ ui }, snapshot());
	});

	it("窄屏保留跨行的中文模型名，扩大宽度后重新排版", async () => {
		const data = snapshot();
		const model = "终端统计模型".repeat(6);
		data.session.modelId = model;
		await showStats({ ui: dialogUi(viewer => {
			const narrow = viewer.render(29).map(stripTerminalSequences);
			expect(narrow.every(line => visibleWidth(line) <= 29)).toBe(true);
			expect(narrow.map(line => line.slice(2, -2).trim()).join("")).toContain(model);
			expect(viewer.render(140).join("\n")).toContain(model);
			viewer.handleInput?.("q");
		}) }, data);
	});
});

const cwd = path.resolve("o-pi");

function snapshot(): StatsSnapshot {
	return {
		session: {
			cwd,
			modelId: "claude-sonnet",
			modelProvider: "anthropic",
			modelReasoning: true,
			thinkingLevel: "high",
			status: "ready",
			userTurns: 10,
			assistantTurns: 8,
		},
		usage: {
			inputTokens: 122000,
			outputTokens: 18000,
			cacheReadTokens: 310000,
			cacheWriteTokens: 44000,
			totalObservedTokens: 494000,
			lastTurnTokens: 21000,
			averageTokensPerAssistantTurn: 13700,
			costUsd: 0.084,
			lastCostUsd: 0.006,
			cacheWarming: { requests: 2, tokens: 40000, costUsd: 0.01 },
		},
		cache: { latestHitRate: 84.1, totalHitRate: 70.3, readWriteRatio: 7.0 },
		context: {
			totalTokens: 86400,
			contextWindow: 200000,
			percent: 43.2,
			remainingTokens: 113600,
			confidence: "mixed",
			notes: [],
			items: [
				{ id: "system", label: "system prompt", tokens: 12100, share: 14, note: "custom prompt" },
				{ id: "tool_definitions", label: "tool definitions", tokens: 15500, share: 18, note: "12 active tools" },
				{ id: "project_context", label: "project context", tokens: 2600, share: 3, note: "AGENTS.md" },
				{ id: "conversation_history", label: "conversation history", tokens: 33400, share: 38.7, note: "28 messages" },
				{ id: "tool_outputs", label: "tool outputs", tokens: 20800, share: 24.1, note: "read / grep / bash" },
				{ id: "unknown_delta", label: "unknown delta", tokens: 2000, share: 2.3, note: "provider overhead" },
			],
		},
		tools: {
			activeCount: 12,
			totalCount: 14,
			calls: 37,
			successes: 35,
			failures: 2,
			byName: [
				{ name: "read", calls: 14 },
				{ name: "grep", calls: 7 },
				{ name: "edit", calls: 5 },
				{ name: "bash", calls: 4 },
			],
		},
		generatedAt: "2026-07-05T00:00:00.000Z",
	};
}
