import type { ToolPreferences } from "./types.ts";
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

export function savedToolEntries(tools: readonly string[], entries: readonly string[] | undefined): string[] {
	const selected = tools.filter(name => name !== "tool_search");
	const modifiers = entries?.filter(isSearchModifier) ?? [];
	// 纯增减列表会继承默认工具。保留显式搜索策略时，用同名增删表达空基集。
	if (!selected.length && modifiers.length) return ["read", "-read", ...modifiers];
	return [...selected, ...modifiers];
}

export function isToolModifier(entry: string): boolean {
	return entry.startsWith("+") || entry.startsWith("-");
}

export function applyToolModifiers(base: readonly string[], entries: readonly string[]): string[] {
	const tools = [...base];
	for (const entry of entries) {
		if (!isToolModifier(entry)) continue;
		const name = entry.slice(1);
		const index = tools.indexOf(name);
		if (entry.startsWith("+") && index === -1 && name) tools.push(name);
		else if (entry.startsWith("-") && index !== -1) tools.splice(index, 1);
	}
	return tools;
}

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined): string[] {
	if (entries === undefined) return [...active];
	const names = entries.filter(name => !isToolModifier(name));
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	const base = entries.length === 0 || names.length > 0 ? [...active.filter(name => name === "tool_search"), ...names] : active;
	return applyToolModifiers([...new Set(base)], entries);
}

export interface ToolPresetConfig {
	shell: ShellName;
	defaultTools: readonly string[];
}

/** 同一 Shell 可能同时来自占位符和显式选择，写回时保留两者。 */
export function portableTools(tools: readonly string[], entries: readonly string[] | undefined, { shell, defaultTools }: ToolPresetConfig) {
	const symbolic = resolveToolDefaults(defaultTools, entries);
	if (!symbolic.includes(shell)) return tools.map(name => name === shell ? "$shell" : name);
	if (!symbolic.includes("$shell")) return tools;
	return tools.flatMap(name => name === shell ? ["$shell", shell] : [name]);
}
