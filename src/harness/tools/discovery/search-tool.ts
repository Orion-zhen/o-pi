import type { CodemodeJsonSchema } from "@earendil-works/pi-codemode";
import { searchCatalog } from "@earendil-works/pi-codemode/discovery";
import type { ToolSelection } from "./directory.ts";
import { Type, type Static } from "typebox";
import { isSearchableTool } from "./search.ts";

const parameters = Type.Object({
	query: Type.String({ description: "Search query for deferred tools." }),
	limit: Type.Optional(Type.Number({ description: "Maximum number of tools to return. Defaults to 8." })),
});

export function searchTool(selection: ToolSelection) {
	return {
		name: "tool_search", label: "tool_search", parameters, exposure: "model-only" as const, defaultActive: true,
		description: "# Tool discovery\n\nSearches over deferred tool metadata with BM25 and exposes matching tools for the next model call.\n\nSome of the tools, such as tools of MCP servers, may not have been provided to you upfront, and you should use this tool (`tool_search`) to search for the required tools. For MCP tool discovery, always use `tool_search`.",
		reachesTools: () => "all" as const,
		async execute(_id: string, { query, limit = 8 }: Static<typeof parameters>) {
			if (!query.trim()) throw new Error("query must not be empty");
			if (!Number.isInteger(limit) || limit <= 0) throw new Error("limit must be a positive integer");
			const active = selection.getActiveToolNames();
			const candidates = selection.getAllTools().filter(tool => !active.includes(tool.name) && isSearchableTool(tool));
			const matches = searchCatalog({
				tools: candidates.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters as CodemodeJsonSchema, ...(tool.namespace && { namespace: tool.namespace.name }) })),
				namespaces: candidates.flatMap(tool => tool.namespace ?? []),
			}, query, limit);
			const loaded = matches.map(tool => tool.name);
			if (loaded.length) selection.setActiveToolsByName([...active, ...loaded]);
			const text = matches.length ? `Loaded ${matches.length} tool${matches.length === 1 ? "" : "s"}. They are available from your next call:\n${matches.map(tool => `- ${tool.name}: ${tool.description?.trim().split(/\r?\n/)[0] ?? ""}`).join("\n")}` : "No matching tools found.";
			return { content: [{ type: "text" as const, text }], details: { loaded } };
		},
	};
}
