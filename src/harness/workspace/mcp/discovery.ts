export function discoverySection(servers: ReadonlyMap<string, string>, mode: "codemode" | "tool_search"): string | undefined {
	if (!servers.size) return;
	let section = mode === "codemode" ? 'Discover MCP tools with api("namespace") inside codemode:' : "Discover MCP tools with tool_search:";
	const entries = [...servers].sort(([a], [b]) => a.localeCompare(b));
	const namesLength = entries.reduce((length, [name]) => length + name.length + 3, section.length);
	const summaryLimit = Math.min(250, Math.floor((4096 - namesLength) / entries.length) - 2);
	for (const [index, [name, summary]] of entries.entries()) {
		const description = summaryLimit > 0 ? summary.slice(0, summaryLimit) : "";
		const line = `\n- ${name}${description ? `: ${description}` : ""}`;
		const omitted = `\n- ... ${entries.length - index} more`;
		if (namesLength > 4096 && section.length + line.length + omitted.length > 4096) return section + omitted;
		section += line;
	}
	return section;
}
