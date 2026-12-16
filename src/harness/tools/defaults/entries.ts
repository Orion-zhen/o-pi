/** 与 SDK 一致，缺失的列表和显式空列表含义不同。 */
export function toolEntries(value: unknown): string[] | undefined {
	if (value == null) return undefined;
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function manualToolNames(tools: readonly string[]): string[] {
	return [...new Set(tools)].filter(name => name !== "tool_search");
}

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined): string[] {
	if (entries === undefined) return [...active];
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	return [...new Set([...active.filter(name => name === "tool_search"), ...entries])];
}
