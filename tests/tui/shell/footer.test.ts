import path from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { formatFooter } from "../../../src/tui/shell/footer.ts";
import type { TuiFooterSnapshot } from "../../../src/tui/types.ts";
import { defaultTuiConfig, plainTheme } from "./fixtures.ts";

const config = defaultTuiConfig().footer;
const theme = plainTheme();
const empty: TuiFooterSnapshot = {
	cwd: path.resolve("repo", "o-pi"), git: "main", context: undefined,
	tools: { activeNames: ["read", "grep"], allNames: ["read", "grep", "edit"] },
	usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 },
	cache: {}, usingSubscription: false,
};

it("尚无用量时只显示工具数，订阅会话另标估算费用", () => {
	expect(formatFooter(empty, config, 120, theme)[1]).toBe("tools 2/3");
	expect(formatFooter({ ...empty, usingSubscription: true }, config, 120, theme)[1]).toContain("~$0.000 (sub)");
});

it("收到回复后显示用量和实报费用，缩窄终端时保留缓存命中率和工具数", () => {
	const snapshot: TuiFooterSnapshot = {
		...empty, context: { tokens: 18_000, contextWindow: 100_000, percent: 18 },
		usage: { inputTokens: 12_000, outputTokens: 4_000, cacheReadTokens: 0, cacheWriteTokens: 2_000, totalObservedTokens: 18_000, costUsd: 0, costFromProvider: true },
		cache: { latestHitRate: 0, totalHitRate: 0 },
	};
	const [workspace, usage] = formatFooter(snapshot, config, 120, theme);
	expect(workspace).toContain("main");
	expect(workspace).toContain("ctx 18.0%/100k");
	expect(usage).toContain("↑12k ↓4.0k");
	expect(usage).toContain("cache R0 W2.0k hit 0.0% total 0.0% · $0.000");

	const narrow = formatFooter(snapshot, config, 54, theme);
	expect(narrow).toHaveLength(2);
	expect(narrow.every(line => visibleWidth(line) <= 54)).toBe(true);
	expect(narrow[1]).toContain("cache hit 0.0% total 0.0%");
	expect(narrow[1]).toContain("tools 2/3");
});
