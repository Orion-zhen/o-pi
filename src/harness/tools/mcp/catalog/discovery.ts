import { mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import type { McpServerEntry } from "../types.ts";

export function serverNamespace(entry: McpServerEntry, instructions?: string) {
	const summary = mcpServerSummary(entry.config.description, instructions);
	const description = summary.length <= 250 ? summary : `${summary.slice(0, 249).replace(/[\uD800-\uDBFF]$/u, "").trimEnd()}…`;
	return {
		name: mcpNamespace(entry.name), aliases: [entry.name],
		...(description ? { description } : {}), ...(instructions ? { instructions } : {}),
	};
}

export function discoverySection(servers: ReadonlyMap<string, string>): string | undefined {
	if (!servers.size) return;
	let section = "Discover MCP tools with tool_search:";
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
