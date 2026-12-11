import type { ExtensionAPI, ToolDefinition, McpExposure } from "@earendil-works/pi-coding-agent";
import { createMcpToolName, mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import type { TSchema } from "typebox";
import { createMcpToolDefinition, toToolExposure, type McpToolDetails } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/tools.js";
import type { McpServerConnection } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { createMcpResourceToolDefinitions } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/resources.js";
import { getMcpToolExposure } from "./validate.ts";
import { exposureOf, isDemoted, isEnabled, type McpServer } from "./server.ts";

export type McpDefinition = ReturnType<typeof createMcpToolDefinition>;
export type McpCatalogTools = Pick<ExtensionAPI, "getActiveTools" | "setActiveTools" | "getAllTools"> & { registerTool(tool: McpDefinition): void };

export function connectionTools(servers: McpServer[], pi: McpCatalogTools, toolOwners: Map<string, string>) {
	const findServer = (name: string) => servers.find(server => server.entry.name === name);

	const serverTools = new Map<string, Set<string>>();

	const definitions = new Map<string, ToolDefinition<TSchema, McpToolDetails>>();
	const registerTools = (connection: McpServerConnection) => {
		const server = connection.entry.name;
		const entry = findServer(server)?.entry ?? connection.entry;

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
				getClient: async () => {

					const current = findServer(server);
					if (!current || !isEnabled(current)) throw new Error(`MCP server "${server}" is disabled.`);
					const client = current.connection;
					if (!client) throw new Error(`MCP server "${server}" is still starting.`);
					if (
						getMcpToolExposure(current.entry.config, tool.name) === "hidden" ||
						(client.state === "connected" && !client.tools.some((offered) => offered.name === tool.name))
					) {
						throw new Error(`MCP tool "${server}/${tool.name}" is no longer available.`);
					}
					return client;
				},
				readableResources: () => resourceServers().some((current) => current.name === server),
			});
			definitions.set(definition.name, definition);
			pi.registerTool(definition);
		}
		serverTools.set(server, current);

		for (const name of previous) {
			const definition = definitions.get(name);
			if (!current.has(name) && definition) pi.registerTool({ ...definition, exposure: "hidden" });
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
		for (const definition of resourceDefinitions) pi.registerTool(definition);
		if (wasDirect) {
			const names = new Set(resourceDefinitions.map((definition) => definition.name));
			pi.setActiveTools(pi.getActiveTools().filter((name) => !names.has(name)));
		}
	};

	return registerTools;
}

function shortSummary(text: string) { return text.length <= 250 ? text : `${text.slice(0, 249).replace(/[\uD800-\uDBFF]$/u, "").trimEnd()}…`; }
