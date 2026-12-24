export function manualToolNames(tools: readonly string[]): string[] {
	return [...new Set(tools)].filter(name => name !== "tool_search");
}

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined): string[] {
	if (entries === undefined) return [...active];
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	return [...new Set([...active.filter(name => name === "tool_search"), ...entries])];
}
