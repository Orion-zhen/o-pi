import { visibleWidth } from "@earendil-works/pi-tui";
import { formatTokens, formatWorkspace } from "../../components/format.ts";
import { joinParts } from "../../components/text.ts";
import type { ContextBreakdownItem, StatsSnapshot } from "../../../harness/stats/types.ts";

/** 按宽度选择 /stats 布局，最终折行由查看器负责。 */
export function renderStats(snapshot: StatsSnapshot, width: number): string[] {
	return [
		...renderContext(snapshot, width),
		"",
		width < 70 ? "Usage" : "Session usage",
		formatUsage(snapshot),
		"",
		"Cache · conversation requests",
		formatCache(snapshot),
		"",
		"Cost",
		formatCost(snapshot),
		"",
		"Tools",
		formatToolsSummary(snapshot),
		formatToolsByName(snapshot),
	];
}

function renderContext(snapshot: StatsSnapshot, width: number): string[] {
	if (width < 70) return [
		alignLine("Stats", "q close", width),
		formatWorkspaceStatus(snapshot),
		formatModelStatus(snapshot),
		formatCompactContext(snapshot),
		...snapshot.context.items.map(compactBreakdownLine),
	];
	const wide = width >= 100;
	const widths: [number, number, number] = wide ? [26, 11, 8] : [18, 9, 6];
	return [
		alignLine(wide ? "Stats · current session" : "Stats · session", "q close  ↑↓ scroll", width),
		alignLine(formatWorkspaceStatus(snapshot), formatModelStatus(snapshot), width),
		formatSummaryLine(snapshot),
		"",
		`Context breakdown · ${wide ? "current request window · " : ""}~estimated`,
		renderBreakdownBar(snapshot.context.items),
		"",
		columns(["source", "tokens", wide ? "share" : "%", "note"], widths),
		...snapshot.context.items.map((item) => columns([
			wide ? item.label : shortLabel(item), `~${formatTokens(item.tokens)}`,
			formatShare(item.share, wide), wide ? item.note ?? "" : shortNote(item),
		], widths)),
	];
}

function formatWorkspaceStatus(snapshot: StatsSnapshot): string {
	return joinParts([formatWorkspace(snapshot.session.cwd), snapshot.session.status]);
}

function formatModelStatus(snapshot: StatsSnapshot): string {
	const model = snapshot.session.modelId === undefined ? undefined : joinParts([snapshot.session.modelProvider, snapshot.session.modelId], "/");
	return joinParts([model, snapshot.session.modelReasoning ? snapshot.session.thinkingLevel : undefined, snapshot.session.usingSubscription ? "subscription" : undefined]);
}

function formatSummaryLine(snapshot: StatsSnapshot): string {
	const context = snapshot.context;
	return joinParts([
		context.totalTokens !== undefined && context.contextWindow !== undefined ? `ctx ~${formatTokens(context.totalTokens)} / ${formatTokens(context.contextWindow)}` : undefined,
		context.percent !== undefined ? `${context.percent.toFixed(1)}%` : undefined,
		snapshot.cache.latestHitRate !== undefined ? `cache hit ${snapshot.cache.latestHitRate.toFixed(1)}%` : undefined,
		snapshot.usage.costUsd !== undefined ? `${snapshot.usage.costFromProvider ? "" : "~"}$${snapshot.usage.costUsd.toFixed(3)}` : undefined,
		`${snapshot.tools.activeCount}/${snapshot.tools.totalCount} tools`,
	]);
}

function renderBreakdownBar(items: ContextBreakdownItem[]): string {
	const parts = items.filter((item) => (item.share ?? 0) >= 0.5).map((item) => `[ ${shortLabel(item)} ${formatShare(item.share, true)} ]`);
	return parts.join(" ");
}

function formatCompactContext(snapshot: StatsSnapshot): string {
	const context = snapshot.context;
	return joinParts([
		context.totalTokens !== undefined && context.contextWindow !== undefined ? `Context · ~${formatTokens(context.totalTokens)}/${formatTokens(context.contextWindow)}` : "Context",
		context.percent !== undefined ? `${context.percent.toFixed(1)}%` : undefined,
	]);
}

function compactBreakdownLine(item: ContextBreakdownItem): string {
	return `${padEnd(shortLabel(item), 14)} ${padStart(`~${formatTokens(item.tokens)}`, 8)} ${padStart(formatShare(item.share, true), 6)}`;
}

function formatUsage(snapshot: StatsSnapshot): string {
	const usage = snapshot.usage;
	return joinParts([
		`input ${formatTokens(usage.inputTokens)}`,
		`output ${formatTokens(usage.outputTokens)}`,
		`cache read ${formatTokens(usage.cacheReadTokens)}`,
		`cache write ${formatTokens(usage.cacheWriteTokens)}`,
		`observed ${formatTokens(usage.totalObservedTokens)}`,
		usage.lastTurnTokens !== undefined ? `last turn ${formatTokens(usage.lastTurnTokens)}` : undefined,
		usage.averageTokensPerAssistantTurn !== undefined ? `avg/turn ${formatTokens(usage.averageTokensPerAssistantTurn)}` : undefined,
		`turns ${snapshot.session.assistantTurns}`,
	]);
}

function formatCache(snapshot: StatsSnapshot): string {
	const cache = snapshot.cache;
	const value = joinParts([
		cache.latestHitRate !== undefined ? `latest hit ${cache.latestHitRate.toFixed(1)}%` : undefined,
		cache.totalHitRate !== undefined ? `total hit ${cache.totalHitRate.toFixed(1)}%` : undefined,
		cache.readWriteRatio !== undefined ? `read/write ${cache.readWriteRatio.toFixed(1)}x` : undefined,
	]);
	return value || "unknown";
}

function formatCost(snapshot: StatsSnapshot): string {
	return joinParts([
		snapshot.usage.costUsd !== undefined ? `total ${snapshot.usage.costFromProvider ? "" : "~"}$${snapshot.usage.costUsd.toFixed(3)}` : undefined,
		snapshot.usage.lastCostUsd !== undefined ? `last ${snapshot.usage.lastCostFromProvider ? "" : "~"}$${snapshot.usage.lastCostUsd.toFixed(3)}` : undefined,
		snapshot.usage.cacheWarming ? `cache warming ${snapshot.usage.cacheWarming.requests} requests / ${formatTokens(snapshot.usage.cacheWarming.tokens)} tokens / ${snapshot.usage.cacheWarming.costFromProvider ? "" : "~"}$${snapshot.usage.cacheWarming.costUsd.toFixed(3)}` : undefined,
	]) || "unknown";
}

function formatToolsSummary(snapshot: StatsSnapshot): string {
	return joinParts([
		`${snapshot.tools.calls} calls`,
		snapshot.tools.successes !== undefined ? `${snapshot.tools.successes} ok` : undefined,
		snapshot.tools.failures !== undefined ? `${snapshot.tools.failures} failed` : undefined,
	]);
}

function formatToolsByName(snapshot: StatsSnapshot): string {
	const parts = snapshot.tools.byName.slice(0, 8).map((tool) => `${tool.name} ${tool.calls}${tool.failures !== undefined ? `/${tool.failures} failed` : ""}`);
	return parts.length > 0 ? parts.join(" · ") : "no tool calls";
}

function shortLabel(item: ContextBreakdownItem): string {
	if (item.id === "tool_definitions") return "tools";
	if (item.id === "project_context") return "project";
	if (item.id === "conversation_history") return "history";
	if (item.id === "tool_outputs") return "tool output";
	if (item.id === "current_user") return "current user";
	if (item.id === "unknown_delta") return "delta";
	return item.label.replace(" prompt", "");
}

function shortNote(item: ContextBreakdownItem): string {
	if (item.note === undefined) return "";
	return item.note.replace("messages", "msgs").replace("active tools", "tools").replace("latest user message", "latest input");
}

function columns(values: [string, string, string, string], widths: [number, number, number]): string {
	const [firstWidth, secondWidth, thirdWidth] = widths;
	const fixed = `${padEnd(values[0], firstWidth)}  ${padStart(values[1], secondWidth)}  ${padStart(values[2], thirdWidth)}  `;
	return `${fixed}${values[3]}`;
}

function alignLine(left: string, right: string, width: number): string {
	if (right.length === 0) return left;
	const gap = width - visibleWidth(left) - visibleWidth(right);
	if (gap <= 1) return `${left} ${right}`;
	return `${left}${" ".repeat(gap)}${right}`;
}

function padEnd(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

function padStart(text: string, width: number): string {
	return " ".repeat(Math.max(0, width - visibleWidth(text))) + text;
}

function formatShare(value: number | undefined, withPercent: boolean): string {
	if (value === undefined) return "unknown";
	return `${value.toFixed(1)}${withPercent ? "%" : ""}`;
}
