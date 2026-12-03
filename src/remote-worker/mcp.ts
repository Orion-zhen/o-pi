import path from "node:path";
import { pathToFileURL } from "node:url";
import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import { isPlainRecord } from "../harness/file-tools/pi/guards.ts";
import { isJsonRpcRequest, McpHttpError, McpSessionExpiredError, STATELESS_PROTOCOL_VERSION, type McpTransport } from "@earendil-works/pi-mcp";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { createDefaultTransport } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { mcpPresentation, type McpCatalog } from "../harness/workspace/mcp.ts";
import type { McpRequest, McpSendFailure } from "../harness/remote-workspaces/protocol.ts";
import type { Reply } from "./reply.ts";

export function workspaceMcp(root: string) {
	const roots = { roots: [{ uri: pathToFileURL(root).href, name: path.basename(root) }] };
	let definitions: McpServerEntry[] = [];
	const connections = new Map<string, { transport: McpTransport; stateless: boolean }>();
	function catalog(): McpCatalog {
		// SDK 必查 agentDir/mcp.json。用可执行文件作为父路径，确保只加载项目配置。
		const { servers, errors, autoEnableCodemode } = loadMcpConfig({ cwd: root, agentDir: process.execPath, projectTrusted: true });
		definitions = servers;
		return { servers: servers.map(({ name, config }) => ({ name, transport: "url" in config ? "http" : "stdio", presentation: mcpPresentation(config) })),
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
				void transport.send({ jsonrpc: "2.0", id: message.id, result: roots }).catch(ended.resolve);
				return;
			}
			void reply.record(message).catch(ended.resolve);
		});
		transport.onError(ended.resolve);
		transport.onClose(stop);
		signal.addEventListener("abort", stop, { once: true });
		connections.set(id, { transport, stateless: false });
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
				const statelessRequest = stateless && isJsonRpcRequest(message);
				const params = statelessRequest ? message.params : undefined;
				// 无状态协议把 roots/list 的答复放进下一次请求，路径须由工作区所在机器生成。
				if (isPlainRecord(params) && isPlainRecord(params.inputResponses)) {
					for (const [key, answer] of Object.entries(params.inputResponses)) {
						if (isPlainRecord(answer) && Array.isArray(answer.roots)) params.inputResponses[key] = roots;
					}
				}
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
				if (statelessRequest && transport.sendsHeaders && !signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
				return;
			}
			default: throw new Error("Unknown MCP request");
		}
	};
}
