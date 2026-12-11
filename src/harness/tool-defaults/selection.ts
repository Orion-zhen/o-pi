import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "../session/types.ts";
import { isSearchModifier } from "./settings.ts";

export const DEFAULT_TOOL_NAMES = ["read", "bash", "edit", "write"];

export function recordedToolSelection(branch: readonly SessionEntry[]): string[] | undefined {
	let systems: SystemMessage[] = [];
	for (const entry of branch) {
		if (entry.type === "compaction" && entry.systemMessage) systems = [entry.systemMessage];
		else if (entry.type === "message" && entry.message.role === "system") systems.push(entry.message);
	}
	return systems.length ? getCurrentTools(systems).map(tool => tool.name) : undefined;
}

export function branchToolSelection(branch: readonly SessionEntry[], active: string[], base: string[], entries: string[] | undefined, cli: string[] = []) {
	const recorded = recordedToolSelection(branch);
	if (!recorded) return resolveToolDefaults(base, entries, cli);
	if (active.includes("tool_search") && !recorded.includes("tool_search")) recorded.push("tool_search");
	return applyToolModifiers(recorded, [...entries?.filter(isSearchModifier) ?? [], ...cli]);
}

export function isToolModifier(entry: unknown): boolean {
	return typeof entry === "string" && (entry.startsWith("+") || entry.startsWith("-"));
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

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined, cli: readonly string[] = []): string[] {
	if (entries === undefined) return applyToolModifiers(active, cli);
	const names = entries.filter(name => !isToolModifier(name));
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	const base = entries.length === 0 || names.length > 0 ? [...active.filter(name => name === "tool_search"), ...names] : active;
	return applyToolModifiers([...new Set(base)], [...entries, ...cli]);
}
