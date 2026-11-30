import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

/** 与 SDK 一致，缺失的列表和显式空列表含义不同。 */
export function toolEntries(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function isSearchModifier(entry: string): boolean {
	return entry === "+tool_search" || entry === "-tool_search";
}

export function parseToolSettings(original: string) {
	const errors: ParseError[] = [];
	const settings: unknown = parse(original.replace(/^\uFEFF/, "") || "{}", errors, { allowTrailingComma: true });
	const error = errors[0];
	if (error) throw new Error(`settings.json: ${printParseErrorCode(error.error)} @${error.offset}`);
	if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error("settings.json must be an object.");
	return { settings, entries: "defaultTools" in settings ? toolEntries(settings.defaultTools) : undefined };
}

export function savedToolEntries(tools: readonly string[], entries: readonly string[] | undefined): string[] {
	const search = entries?.filter((entry) => entry === "tool_search" || isSearchModifier(entry)) ?? [];
	// 只有 +/- 项时 SDK 会继承默认工具。保存空选择时用搜索入口作为唯一的基础工具。
	const base = tools.length === 0 && search.length > 0 && !search.includes("tool_search") ? ["tool_search"] : tools;
	return [...base, ...search];
}
