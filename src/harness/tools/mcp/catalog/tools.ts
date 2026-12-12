import type { McpExposure } from "../types.ts";
import type { ToolSelection } from "../../discovery/directory.ts";
import { createMcpToolName, mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import { createMcpToolDefinition, toToolExposure, type McpDefinition } from "./definition.ts";
import type { McpServerConnection } from "../client/connection.ts";
import { createMcpResourceToolDefinitions } from "./resources.ts";
import { getMcpToolExposure } from "../validate.ts";
import { exposureOf, isDemoted, isEnabled, type McpServer } from "../server.ts";

export type McpCatalogTools = ToolSelection & { registerTool(tool: McpDefinition): void };

export function connectionTools(servers: McpServer[], catalog: McpCatalogTools, toolOwners: Map<string, string>) {
	const serverTools = new Map<string, Set<string>>();

	const definitions = new Map<string, McpDefinition>();
	const registerTools = (connection: McpServerConnection) => {
		const server = connection.entry.name;
		const entry = connection.entry;

		const description = shortSummary(mcpServerSummary(entry.config.description, connection.instructions));
		const namespace = {
			name: mcpNamespace(server),
			aliases: [server],
			...(description ? { description } : {}),
			...(connection.instructions ? { instructions: connection.instructions } : {}),
		};
		const previous = serverTools.get(server) ?? new Set<string>();
		const current = new Set<string>();

		const plain = [...new Set(connection.tools.map((tool) => tool.name))].map((tool) =>
			createMcpToolName(server, tool),
		);
		const assignName = (tool: string, owner: string) => {
			const name = createMcpToolName(server, tool, (candidate) => {
				const existing = toolOwners.get(candidate);
				return (
					(existing !== undefined && existing !== owner) ||
					current.has(candidate) ||
					plain.indexOf(candidate) !== plain.lastIndexOf(candidate)
				);
			});
			toolOwners.set(name, owner);
			current.add(name);
			return name;
		};
		for (const tool of connection.tools) {
			const definition = createMcpToolDefinition({
				server,
				tool,
				name: assignName(tool.name, `${server}\0${tool.name}`),
				exposure: isDemoted(entry, tool)
					? "codemode"
					: toToolExposure(getMcpToolExposure(entry.config, tool.name)),
				namespace,
				timeoutMs: connection.timeoutMs,
				getClient() {
					if (connection.state === "connected" && !connection.tools.some(offered => offered.name === tool.name)) {
						throw new Error(`MCP tool "${server}/${tool.name}" is no longer available.`);
					}
					return connection;
				},
				readableResources: () => resourceServers().some((current) => current.name === server),
			});
			definitions.set(definition.name, definition);
			catalog.registerTool(definition);
		}
		serverTools.set(server, current);

		for (const name of previous) {
			const definition = definitions.get(name);
			if (!current.has(name) && definition) catalog.registerTool({ ...definition, exposure: "hidden" });
		}
		syncResourceTools();
	};
	const serversWithResources = (): McpServer[] =>
		servers.filter(
			(server) => server.connection?.hasResources && isEnabled(server) && exposureOf(server.entry) !== "hidden",
		);
	const resourceServers = (): McpServerConnection[] =>
		serversWithResources().flatMap((server) => (server.connection ? [server.connection] : []));
	let resourceToolsExposure: McpExposure | undefined;

	const syncResourceTools = () => {
		const exposures = new Set(serversWithResources().map((server) => exposureOf(server.entry)));
		const exposure = (["direct", "codemode", "deferred"] as const).find((candidate) => exposures.has(candidate));
		const next = exposure ?? "hidden";
		if (next === resourceToolsExposure || (resourceToolsExposure === undefined && next === "hidden")) return;
		const wasDirect = resourceToolsExposure === "direct";
		resourceToolsExposure = next;
		const resourceDefinitions = createMcpResourceToolDefinitions({ exposure: next, servers: resourceServers });
		for (const definition of resourceDefinitions) catalog.registerTool(definition);
		if (wasDirect) {
			const names = new Set(resourceDefinitions.map((definition) => definition.name));
			catalog.setActiveTools(catalog.getActiveTools().filter((name) => !names.has(name)));
		}
	};

	return registerTools;
}

function shortSummary(text: string) { return text.length <= 250 ? text : `${text.slice(0, 249).replace(/[\uD800-\uDBFF]$/u, "").trimEnd()}…`; }
