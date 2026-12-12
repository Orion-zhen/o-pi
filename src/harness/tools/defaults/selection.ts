import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "../../session/history/types.ts";
import { isSearchModifier } from "./settings.ts";
import type { ShellName } from "../shell/runtime/platform.ts";

export function recordedToolSelection(branch: readonly SessionEntry[]): string[] | undefined {
	let systems: SystemMessage[] = [];
	for (const entry of branch) {
		if (entry.type === "compaction" && entry.systemMessage) systems = [entry.systemMessage];
		else if (entry.type === "message" && entry.message.role === "system") systems.push(entry.message);
	}
	return systems.length ? getCurrentTools(systems).map(tool => tool.name) : undefined;
}

export function branchToolSelection(branch: readonly SessionEntry[], active: string[], base: string[], entries: string[] | undefined) {
	const recorded = recordedToolSelection(branch);
	if (!recorded) return resolveToolDefaults(base, entries);
	if (active.includes("tool_search") && !recorded.includes("tool_search")) recorded.push("tool_search");
	return applyToolModifiers(recorded, entries?.filter(isSearchModifier) ?? []);
}

export function isToolModifier(entry: unknown): boolean {
	return typeof entry === "string" && (entry.startsWith("+") || entry.startsWith("-"));
}

function applyToolModifiers(base: readonly string[], entries: readonly string[]): string[] {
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
