import path from "node:path";
import type { ContextUsage, Theme } from "@earendil-works/pi-coding-agent";
import { joinParts } from "./text.ts";
import type { TuiHomeSnapshot, TuiWorkspace } from "../types.ts";

/** $HOME 下使用 ~，保留路径边界，避免把相似前缀误认为子目录。 */
export function formatWorkspace(cwd: string, remoteHost?: string): string {
	if (remoteHost) return `${remoteHost}:${cwd}`;
	const home = process.env["HOME"] || process.env["USERPROFILE"];
	if (!home) return cwd;
	const relative = path.relative(home, cwd);
	if (!relative) return "~";
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return cwd;
	return `~/${relative.split(path.sep).join("/")}`;
}

export function formatProject(snapshot: TuiWorkspace, theme: Pick<Theme, "fg">): string {
	return joinParts([
		theme.fg("accent", formatWorkspace(snapshot.cwd, snapshot.remoteHost)),
		snapshot.git ? theme.fg("success", snapshot.git) : undefined,
	], theme.fg("dim", " · "));
}

export function formatModel({ model, thinkingLevel, availableProviderCount }: TuiHomeSnapshot): string | undefined {
	if (!model) return undefined;
	let label = model.id;
	if (model.reasoning) label += thinkingLevel === "off" ? " • thinking off" : ` • ${thinkingLevel}`;
	return availableProviderCount > 1 ? `(${model.provider}) ${label}` : label;
}

/** 同时用于启动横幅，未知用量在横幅中显示 ?。 */
export function formatContext(usage: ContextUsage, theme: Pick<Theme, "fg">): string {
	const label = theme.fg("dim", "ctx ");
	const window = formatTokens(usage.contextWindow);
	if (usage.percent === null) return `${label}${theme.fg("muted", `?/${window}`)}`;
	const color = usage.percent >= 90 ? "error" : usage.percent >= 70 ? "warning" : "success";
	return `${label}${theme.fg(color, `${usage.percent.toFixed(1)}%/${window}`)}`;
}

export function formatTokens(count: number): string {
	if (count < 1000) return Math.round(count).toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}
