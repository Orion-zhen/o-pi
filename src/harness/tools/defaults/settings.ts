import { isRecord } from "../../platform/record.ts";
import type { ToolPreferences } from "../../session/settings/types.ts";
import type { ShellName } from "../shell/runtime/platform.ts";

export function defaultShell(shell: ToolPreferences["shell"], platform: NodeJS.Platform): ShellName {
	return platform === "win32" ? shell.windows : shell.other;
}

export function expandShell(entries: readonly string[], shell: ShellName): string[] {
	return entries.map(name => name.replace(/^([+-]?)\$shell$/, `$1${shell}`));
}

/** 与 SDK 一致，缺失的列表和显式空列表含义不同。 */
export function toolEntries(value: unknown): string[] | undefined {
	if (value == null) return undefined;
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function isSearchModifier(entry: string): boolean {
	return entry === "+tool_search" || entry === "-tool_search";
}

export function decodeToolSettings(settings: unknown) {
	if (!isRecord(settings)) throw new Error("tools.jsonc must be an object.");
	return { settings, entries: toolEntries(settings.default_tools) };
}

export function savedToolEntries(tools: readonly string[], entries: readonly string[] | undefined): string[] {
	const selected = tools.filter(name => name !== "tool_search");
	const modifiers = entries?.filter(isSearchModifier) ?? [];
	// 纯增减列表会继承默认工具。保留显式搜索策略时，用同名增删表达空基集。
	if (!selected.length && modifiers.length) return ["read", "-read", ...modifiers];
	return [...selected, ...modifiers];
}
