import { isRecord } from "../config/values.ts";

/** 与 SDK 一致，缺失的列表和显式空列表含义不同。 */
export function toolEntries(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function isSearchModifier(entry: string): boolean {
	return entry === "+tool_search" || entry === "-tool_search";
}

export function decodeToolSettings(settings: unknown) {
	if (!isRecord(settings)) throw new Error("settings.json must be an object.");
	return { settings, entries: toolEntries(settings.defaultTools) };
}

export function savedToolEntries(tools: readonly string[], entries: readonly string[] | undefined): string[] {
	const search = entries?.filter((entry) => entry === "tool_search" || isSearchModifier(entry)) ?? [];
	// 只有 +/- 项时 SDK 会继承默认工具。保存空选择时用搜索入口作为唯一的基础工具。
	const base = tools.length === 0 && search.length > 0 && !search.includes("tool_search") ? ["tool_search"] : tools;
	return [...base, ...search];
}
