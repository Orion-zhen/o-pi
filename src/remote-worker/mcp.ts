import path from "node:path";
import { pathToFileURL } from "node:url";
import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import { isJsonRpcRequest, type McpTransport } from "@earendil-works/pi-mcp";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { createDefaultTransport } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { mcpPresentation, type McpCatalog } from "../harness/workspace/mcp.ts";
import type { McpRequest } from "../harness/remote-workspaces/protocol.ts";
import type { Reply } from "./reply.ts";

export function workspaceMcp(root: string) {
	let definitions: McpServerEntry[] = [];
	const connections = new Map<string, McpTransport>();
	function catalog(): McpCatalog {
		// SDK 必查 agentDir/mcp.json。用可执行文件作为父路径，确保只加载项目配置。
		const { servers, errors, autoEnableCodemode } = loadMcpConfig({ cwd: root, agentDir: process.execPath, projectTrusted: true });
		definitions = servers;
		return { servers: servers.map(({ name, config }) => ({ name, presentation: mcpPresentation(config) })),
			errors, ...(autoEnableCodemode !== undefined && { autoEnableCodemode }) };
	}

	async function open(id: string, name: string, signal: AbortSignal, reply: Reply) {
		const entry = definitions.find(server => server.name === name);
		if (!entry) throw new Error(`Unknown project MCP server: ${name}`);
		const transport = createDefaultTransport(entry, root, undefined);
		const ended = Promise.withResolvers<Error | void>();
		const stop = () => ended.resolve();
		const unsubscribe = transport.onMessage(message => {
			// 会话 SDK 的 cwd 在宿主。服务询问工作目录时，返回真正的工作区。
			if (isJsonRpcRequest(message) && message.method === "roots/list") {
				void transport.send({ jsonrpc: "2.0", id: message.id, result: { roots: [{ uri: pathToFileURL(root).href, name: path.basename(root) }] } }).catch(ended.resolve);
				return;
			}
			void reply.record(message).catch(ended.resolve);
		});
		transport.onError(ended.resolve);
		transport.onClose(stop);
		signal.addEventListener("abort", stop, { once: true });
		connections.set(id, transport);
		try {
			await transport.start();
			await reply.update();
			const error = await ended.promise;
			if (error) throw error;
		} finally {
			unsubscribe();
			signal.removeEventListener("abort", stop);
			connections.delete(id);
			await transport.close();
		}
	}
	function connection(id: string) {
		const transport = connections.get(id);
		if (!transport) throw new Error("Project MCP connection closed");
		return transport;
	}
	return async function handle(request: McpRequest, signal: AbortSignal, reply: Reply) {
		switch (request[0]) {
			case "catalog": return reply.json(catalog());
			case "open": return open(request[1], request[2], signal, reply);
			case "version": return connection(request[1]).setProtocolVersion?.(request[2]);
			case "send": return connection(request[1]).send(request[2], { signal });
			default: throw new Error("Unknown MCP request");
		}
	};
}
