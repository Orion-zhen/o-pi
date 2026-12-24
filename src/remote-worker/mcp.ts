import type { LocalMcpServerEntry } from "../harness/tools/mcp/types.ts";
import { isJsonRpcRequest, McpHttpError, McpSessionExpiredError, STATELESS_PROTOCOL_VERSION, type McpTransport } from "@earendil-works/pi-mcp";
import { loadMcpConfig } from "../harness/tools/mcp/config.ts";
import { createDefaultTransport } from "../harness/tools/mcp/client/transport.ts";
import { mcpPresentation, mcpRoot, type McpCatalog } from "../harness/tools/mcp/workspace.ts";
import type { McpRequest, McpSendFailure } from "../harness/workspace/remote/protocol.ts";
import type { Reply } from "./reply.ts";

export function workspaceMcp(root: string) {
	let definitions: LocalMcpServerEntry[] = [];
	const connections = new Map<string, { transport: McpTransport; stateless: boolean }>();
	function catalog(): McpCatalog {
		const { servers, errors } = loadMcpConfig({ cwd: root, projectTrusted: true });
		definitions = servers;
		return {
			root: mcpRoot(root), errors,
			servers: servers.map(({ name, kind, config }) => ({ name, transport: kind, presentation: mcpPresentation(config) })),
		};
	}

	async function open(id: string, name: string, signal: AbortSignal, reply: Reply) {
		const entry = definitions.find(server => server.name === name);
		if (!entry) throw new Error(`Unknown project MCP server: ${name}`);
		const transport = createDefaultTransport(entry, root, undefined);
		const ended = Promise.withResolvers<Error | void>();
		const stop = () => ended.resolve();
		const unsubscribe = transport.onMessage(reply.record);
		transport.onError(ended.resolve);
		transport.onClose(stop);
		signal.addEventListener("abort", stop, { once: true });
		connections.set(id, { transport, stateless: false });
		try {
			await transport.start();
			await reply.update("");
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
		const state = connections.get(id);
		if (!state) throw new Error("Project MCP connection closed");
		return state;
	}
	return async function handle(request: McpRequest, signal: AbortSignal, reply: Reply) {
		switch (request[0]) {
			case "catalog": return reply.json(catalog());
			case "open": return open(request[1], request[2], signal, reply);
			case "version": {
				const state = connection(request[1]);
				state.stateless = request[2] === STATELESS_PROTOCOL_VERSION;
				return state.transport.setProtocolVersion?.(request[2]);
			}
			case "send": {
				const [, id, message, headers] = request;
				const { transport, stateless } = connection(id);
				try { await transport.send(message, { signal, ...(headers && { headers }) }); }
				catch (error) {
					// 协议协商读取 HTTP 错误体，连接重试区分 HTTP 状态码与网络错误。
					if (error instanceof McpSessionExpiredError) return reply.json({ kind: "session-expired" } satisfies McpSendFailure);
					if (error instanceof McpHttpError) {
						const handshake = error.status === 400 && isJsonRpcRequest(message) && message.method === "initialize";
						return reply.json({ kind: "http", status: error.status, message: error.message, ...(handshake && { body: error.body }) } satisfies McpSendFailure);
					}
					if (transport.sendsHeaders && error instanceof TypeError) return reply.json({ kind: "network", message: error.message } satisfies McpSendFailure);
					throw error;
				}
				// HTTP send 在收到 SSE 响应头时即可返回。保留任务，直到宿主收到最终答复或取消订阅。
				if (stateless && isJsonRpcRequest(message) && !signal.aborted) {
					await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
				}
				return;
			}
		}
		request satisfies never;
		throw new Error("Unknown MCP request");
	};
}
