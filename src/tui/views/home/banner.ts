import { VERSION, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { WORDMARK_LINES } from "./brand.ts";
import { formatCapabilitySummary } from "./capabilities.ts";
import { formatContext, formatModel, formatProject } from "../../components/format.ts";
import { joinParts } from "../../components/text.ts";
import type { TuiHomeSnapshot, TuiHomeConfig } from "../../types.ts";

const FULL_HINTS = "/ commands · /stats · /tools · /agents · ctrl+o details · esc cancel";
const TINY_HINTS = "/ commands · ctrl+o details";
const STATUS_LABEL_WIDTH = 11;
const SIDE_BY_SIDE_MIN_WIDTH = 96;
const TINY_WIDTH = 44;

type ResolvedLayout = "side_by_side" | "stacked" | "tiny";

/** 复用旧版 regular startup banner；缺失数据直接省略，不伪造状态。 */
export function formatStartupBanner(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_hints" | "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const safeWidth = Math.max(1, width);
	const layout = resolveLayout(safeWidth);
	const lines = layout === "tiny"
		? renderTiny(snapshot, config, safeWidth, theme)
		: layout === "side_by_side"
			? renderSideBySide(snapshot, config, safeWidth, theme)
			: renderStacked(snapshot, config, safeWidth, theme);
	return ["", ...lines.map((line) => truncateToWidth(line, safeWidth, "…"))];
}

function resolveLayout(width: number): ResolvedLayout {
	if (width < TINY_WIDTH) return "tiny";
	return width >= SIDE_BY_SIDE_MIN_WIDTH ? "side_by_side" : "stacked";
}

function renderSideBySide(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_hints" | "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const logo = coloredWordmark(theme);
	const logoWidth = Math.max(...logo.map(visibleWidth));
	const gap = 7;
	const rows = statusRows(snapshot, config, width - logoWidth - gap, theme);
	const lines = logo.map((left, i) => `${left}${" ".repeat(logoWidth - visibleWidth(left) + gap)}${rows[i] ?? ""}`);
	if (config.show_hints) lines.push("", color(theme, "dim", FULL_HINTS));
	return lines;
}

function renderStacked(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_hints" | "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const lines = [...coloredWordmark(theme), "", ...statusRows(snapshot, config, width, theme)];
	if (config.show_hints) lines.push(row("keys", color(theme, "dim", FULL_HINTS), width, theme));
	return lines;
}

function renderTiny(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_hints" | "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const workspace = formatProject(snapshot, theme);
	const title = color(theme, "accent", "O Pi");
	const lines = [joinParts([title, workspace], color(theme, "dim", " · "))];
	lines.push(formatTinyTools(snapshot, config, width, theme));
	if (config.show_hints) lines.push(color(theme, "dim", TINY_HINTS));
	return lines;
}

function statusRows(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const workspace = formatProject(snapshot, theme);
	const model = formatModel(snapshot);
	const contextStatus = formatContextStatus(snapshot, theme);
	const tools = formatTools(snapshot, config, width, theme);
	const skills = formatSkills(snapshot, theme);
	return [
		row("pi", `v${VERSION}`, width, theme),
		workspace ? row("workspace", workspace, width, theme) : undefined,
		model ? row("model", color(theme, "text", model), width, theme) : undefined,
		contextStatus ? row("context", contextStatus, width, theme) : undefined,
		row("tools", tools, width, theme),
		skills ? row("skills", skills, width, theme) : undefined,
	].filter((line): line is string => line !== undefined);
}

function row(label: string, value: string, width: number, theme: Pick<Theme, "fg">): string {
	const labelText = color(theme, "dim", label.padEnd(STATUS_LABEL_WIDTH, " "));
	return labelText + truncateToWidth(value, width - visibleWidth(labelText), "…");
}

function formatContextStatus(snapshot: TuiHomeSnapshot, theme: Pick<Theme, "fg">): string | undefined {
	if (!snapshot.context) return undefined;
	const context = formatContext(snapshot.context, theme);
	const status = color(theme, snapshot.status === "ready" ? "success" : "warning", snapshot.status);
	return joinParts([context, status], color(theme, "dim", " · "));
}

function formatTools(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string {
	const tools = snapshot.tools;
	const activeCount = tools.activeNames.length;
	const totalCount = tools.allNames.length;
	const count = color(theme, activeCount === totalCount ? "success" : "warning", `${activeCount}/${totalCount}`);
	if (!config.show_capabilities) return count;
	const usedWidth = visibleWidth(count) + visibleWidth(" · ");
	const summary = formatCapabilitySummary(
		tools,
		Math.max(1, width - STATUS_LABEL_WIDTH - usedWidth),
		theme,
	);
	return joinParts([count, summary], color(theme, "dim", " · "));
}

function formatSkills(snapshot: TuiHomeSnapshot, theme: Pick<Theme, "fg">): string | undefined {
	const skills = snapshot.skills;
	if (skills === undefined) return undefined;
	return joinParts(
		[color(theme, "success", `${skills.totalCount}`), `model:${skills.modelInvocableCount}`],
		color(theme, "dim", " · "),
	);
}

function formatTinyTools(
	snapshot: TuiHomeSnapshot,
	config: Pick<TuiHomeConfig, "show_capabilities">,
	width: number,
	theme: Pick<Theme, "fg">,
): string {
	const tools = snapshot.tools;
	const activeCount = tools.activeNames.length;
	const totalCount = tools.allNames.length;
	const count = color(theme, activeCount === totalCount ? "success" : "warning", `${activeCount}/${totalCount} tools`);
	const usedWidth = visibleWidth(count) + visibleWidth(" · ");
	const summary = config.show_capabilities ? formatCapabilitySummary(tools, Math.max(1, width - usedWidth), theme) : undefined;
	return joinParts([count, formatTinySkills(snapshot), summary], color(theme, "dim", " · "));
}

function formatTinySkills(snapshot: TuiHomeSnapshot): string | undefined {
	const skills = snapshot.skills;
	if (skills === undefined) return undefined;
	return `skills:${skills.totalCount} model:${skills.modelInvocableCount}`;
}

function coloredWordmark(theme: Pick<Theme, "fg">): string[] {
	return WORDMARK_LINES.map((line) => color(theme, "accent", line));
}

function color(theme: Pick<Theme, "fg">, colorName: Parameters<Theme["fg"]>[0], text: string): string {
	return theme.fg(colorName, text);
}
