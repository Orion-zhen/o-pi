import { createMcpToolName } from "@earendil-works/pi-mcp";
import type { McpExposure } from "../types.ts";
import type { ToolSelection } from "../../discovery/directory.ts";
import { serverNamespace } from "./discovery.ts";
import { createMcpToolDefinition } from "./definition.ts";
import type { McpToolSelection } from "./selection.ts";
import { createMcpResourceToolDefinitions } from "./resources.ts";
import { getMcpToolExposure } from "../validate.ts";
import { exposureOf, type McpServer, type StartedServer } from "../server.ts";

export function connectionTools(enabled: McpServer[], catalog: ToolSelection, selection: McpToolSelection) {
	const resourceServers = () => enabled.flatMap(({ entry, connection }) =>
		connection?.hasResources && exposureOf(entry) !== "hidden" ? [connection] : []);
	let resourceToolsExposure: McpExposure = "hidden";

	function syncResourceTools() {
		const exposures = new Set(resourceServers().map(server => exposureOf(server.entry)));
		const next = (["direct", "codemode", "deferred"] as const).find(candidate => exposures.has(candidate)) ?? "hidden";
		if (next === resourceToolsExposure) return;
		const wasDirect = resourceToolsExposure === "direct";
		resourceToolsExposure = next;
		const definitions = createMcpResourceToolDefinitions({ exposure: next, servers: resourceServers });
		for (const definition of definitions) selection.register(definition);
		if (wasDirect) {
			const names = new Set(definitions.map(definition => definition.name));
			catalog.setActiveToolsByName(catalog.getActiveToolNames().filter(name => !names.has(name)));
		}
	}

	return (server: StartedServer) => {
		const { entry, connection } = server;
		const namespace = serverNamespace(entry, connection.instructions);
		const demoted: string[] = [];
		const current = new Set<string>();
		const plain = new Set<string>(), ambiguous = new Set<string>();
		for (const tool of new Set(connection.tools.map(tool => tool.name))) {
			const name = createMcpToolName(entry.name, tool);
			if (plain.has(name)) ambiguous.add(name);
			plain.add(name);
		}
		for (const tool of connection.tools) {
			const name = createMcpToolName(entry.name, tool.name, candidate => {
				if (current.has(candidate) || ambiguous.has(candidate)) return true;
				const owner = selection.ownerOf(candidate);
				return owner !== undefined && (owner.server !== server || owner.tool !== tool.name);
			});
			current.add(name);
			const exposure = getMcpToolExposure(entry.config, tool.name);
			const definition = createMcpToolDefinition({
				server: entry.name, tool, name, namespace, exposure,
				timeoutMs: connection.timeoutMs,
				getClient() {
					if (connection.state === "connected" && !connection.tools.some(offered => offered.name === tool.name)) {
						throw new Error(`MCP tool "${entry.name}/${tool.name}" is no longer available.`);
					}
					return connection;
				},
				readableResources: () => resourceServers().includes(connection),
			});
			if (exposure === "direct" && definition.scriptOnly) demoted.push(tool.name);
			selection.register(definition, { server, tool: tool.name, exposure });
		}
		selection.withdrawMissing(server, current);
		syncResourceTools();
		return demoted;
	};
}
