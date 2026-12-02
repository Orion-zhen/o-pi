import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatContext, formatTokens, formatWorkspace } from "../components/format.ts";
import { tuiIcon } from "../components/icons.ts";
import { truncateMiddle } from "../components/text.ts";
import type { TuiFooterConfig, TuiFooterSnapshot } from "../types.ts";

const NARROW_WIDTH = 80;

/** 字段按固定区域分组，组内保留配置顺序。 */
export function formatFooter(snapshot: TuiFooterSnapshot, config: TuiFooterConfig, width: number, theme: Pick<Theme, "fg">): string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	const segments = safeWidth >= NARROW_WIDTH ? config.segments : config.narrow_segments;
	const separator = theme.fg("dim", " · ");
	const workspace = theme.fg(config.style.workspace_color, truncateMiddle(formatWorkspace(snapshot.cwd, snapshot.remoteHost), safeWidth > NARROW_WIDTH ? 40 : 22));
	const git = snapshot.git ? theme.fg(config.style.git_color, `${tuiIcon("git")} ${snapshot.git}`) : undefined;
	const context = snapshot.context && snapshot.context.percent !== null ? formatContext(snapshot.context, theme) : undefined;
	const { costUsd, costFromProvider } = snapshot.usage;
	const cost = costUsd !== undefined || snapshot.usingSubscription
		? theme.fg("dim", `${costUsd !== undefined && costFromProvider ? "" : "~"}$${(costUsd ?? 0).toFixed(3)}${snapshot.usingSubscription ? " (sub)" : ""}`) : undefined;
	const left: string[] = [];
	const right: string[] = [];
	const secondary: Array<"tokens" | "cost"> = [];
	for (const segment of segments) {
		switch (segment) {
			case "cwd": left.push(workspace); break;
			case "git": if (git !== undefined) left.push(git); break;
			case "ctx": if (context !== undefined) right.push(context); break;
			case "tokens": case "cost": secondary.push(segment); break;
		}
	}

	const tools = theme.fg("dim", `tools ${snapshot.tools.activeNames.length}/${snapshot.tools.allNames.length}`);
	const secondaryWidth = safeWidth - visibleWidth(tools) - 1;
	const costWidth = cost === undefined ? 0 : secondary.filter(segment => segment === "cost").length * (visibleWidth(cost) + visibleWidth(separator));
	const tokens = secondary.includes("tokens") ? formatTokenStats(snapshot, secondaryWidth - costWidth) : undefined;
	const tokenText = tokens === undefined ? undefined : theme.fg("dim", tokens);
	const usage = secondary.map((segment) => segment === "tokens" ? tokenText : cost).filter(part => part !== undefined).join(separator);
	return [alignLine(left.join(separator), right.join(separator), safeWidth), alignLine(usage, tools, safeWidth)];
}

/** 空间不足时两侧按原有比例截断，不采用 Home 的右侧优先策略。 */
function alignLine(left: string, right: string, width: number): string {
	if (right.length === 0) return truncateToWidth(left, width, "…");
	if (left.length === 0) return truncateToWidth(right, width, "…");
	const leftWidth = visibleWidth(left);
	const rightWidth = visibleWidth(right);
	if (leftWidth + rightWidth + 1 <= width) return `${left}${" ".repeat(width - leftWidth - rightWidth)}${right}`;
	const leftBudget = Math.min(leftWidth, Math.max(1, Math.floor((width - 1) * 0.55)));
	const rightBudget = Math.max(1, width - leftBudget - 1);
	const clippedLeft = truncateToWidth(left, leftBudget, "…");
	const clippedRight = truncateToWidth(right, rightBudget, "…");
	const gap = Math.max(1, width - visibleWidth(clippedLeft) - visibleWidth(clippedRight));
	return truncateToWidth(`${clippedLeft}${" ".repeat(gap)}${clippedRight}`, width, "…");
}

function formatTokenStats(snapshot: TuiFooterSnapshot, width: number): string | undefined {
	const { inputTokens, outputTokens } = snapshot.usage;
	const io = [inputTokens > 0 ? `↑${formatTokens(inputTokens)}` : "", outputTokens > 0 ? `↓${formatTokens(outputTokens)}` : ""].filter(Boolean).join(" ");
	const cache = formatCacheStats(snapshot, width);
	if (cache === undefined) return io || undefined;
	if (width < 44) return cache;
	return (width < 64 ? [cache, io] : [io, cache]).filter(Boolean).join(" ");
}

function formatCacheStats({ usage, cache }: TuiFooterSnapshot, width: number): string | undefined {
	const counts = usage.cacheReadTokens > 0 || usage.cacheWriteTokens > 0
		? [`R${formatTokens(usage.cacheReadTokens)}`, `W${formatTokens(usage.cacheWriteTokens)}`] : [];
	const rates = [
		cache.latestHitRate !== undefined ? `hit ${cache.latestHitRate.toFixed(1)}%` : undefined,
		cache.totalHitRate !== undefined ? `total ${cache.totalHitRate.toFixed(1)}%` : undefined,
	].filter(part => part !== undefined);
	if (!counts.length && !rates.length) return undefined;
	if (width < 44 && rates.length) return `cache ${rates.join(" ")}`;
	return `cache ${[counts.join(width < 64 ? "/" : " "), ...rates].filter(Boolean).join(" ")}`;
}
