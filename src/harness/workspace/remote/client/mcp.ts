import { randomUUID } from "node:crypto";
import { McpHttpError, McpSessionExpiredError, mcpNamespace, parseJsonRpcMessage, type JsonRpcMessage, type McpTransport, type McpTransportSendOptions } from "@earendil-works/pi-mcp";
import { EventEmitter } from "node:events";
import { createDefaultTransport } from "../../../tools/mcp/client/transport.ts";
import { updateMcpServerConfig } from "../../../tools/mcp/config.ts";
import { sessionMcpConfig, type McpCatalog, type WorkspaceMcp } from "../../../tools/mcp/workspace.ts";
import type { McpSendFailure } from "../protocol.ts";
import type { RemoteSession } from "./session.ts";

const MCP_MESSAGE_LIMIT = 16 * 1024 * 1024;

/** 只转发协议消息。worker 按服务名在工作区创建真正的传输。 */
class ProjectMcpTransport implements McpTransport {
	private readonly events = new EventEmitter<{ message: [JsonRpcMessage]; failure: [Error]; close: [] }>();
	private readonly id = randomUUID();
	private readonly lifetime = new AbortController();
	private finished?: Promise<void>;

	constructor(private readonly remote: RemoteSession, private readonly name: string, readonly sendsHeaders: boolean) {}

	onMessage(listener: (message: JsonRpcMessage) => void) {
		this.events.on("message", listener);
		return () => this.events.off("message", listener);
	}
	onError(listener: (error: Error) => void) {
		this.events.on("failure", listener);
		return () => this.events.off("failure", listener);
	}
	onClose(listener: () => void) {
		this.events.once("close", listener);
		return () => this.events.off("close", listener);
	}
	private emitError(error: unknown) {
		this.events.emit("failure", error instanceof Error ? error : new Error(String(error)));
	}

	start() {
		const ready = Promise.withResolvers<void>();
		this.finished = this.remote.collect(["mcp", ["open", this.id, this.name]], MCP_MESSAGE_LIMIT, this.lifetime.signal, bytes => {
			if (!bytes.length) ready.resolve();
			else this.events.emit("message", parseJsonRpcMessage(JSON.parse(bytes.toString())));
		}).then(() => { ready.reject(new Error("Project MCP connection closed")); }, error => {
			ready.reject(error);
			if (!this.lifetime.signal.aborted) this.emitError(error);
		}).finally(() => this.events.emit("close"));
		return ready.promise;
	}
	async send(message: JsonRpcMessage, { signal, headers }: McpTransportSendOptions = {}) {
		const { bytes } = await this.remote.collect(["mcp", headers ? ["send", this.id, message, headers] : ["send", this.id, message]], MCP_MESSAGE_LIMIT, signal);
		if (!bytes.length) return;
		const failure: McpSendFailure = JSON.parse(bytes.toString());
		switch (failure.kind) {
			case "session-expired": throw new McpSessionExpiredError();
			case "network": throw new TypeError(failure.message);
			case "http": throw new McpHttpError(failure.status, failure.message, failure.body);
		}
	}
	setProtocolVersion(version: string) {
		void this.remote.request(["mcp", ["version", this.id, version]]).catch(error => this.emitError(error));
	}
	async close() { this.lifetime.abort(); await this.finished; }
}

type McpContext = Parameters<WorkspaceMcp["loadConfig"]>[0];

export function remoteMcp(remote: RemoteSession, projectFile: string, trusted: (ctx: McpContext) => boolean) {
	return {
		async loadConfig(ctx: McpContext) {
			const global = sessionMcpConfig(ctx, false);
			if (!trusted(ctx)) return global;
			const { bytes } = await remote.collect(["mcp", ["catalog"]], MCP_MESSAGE_LIMIT);
			const project: McpCatalog = JSON.parse(bytes.toString());
			const servers = new Map(global.servers.map(entry => [mcpNamespace(entry.name), entry]));
			const errors = [...global.errors, ...project.errors];
			for (const { name, transport, presentation } of project.servers) {
				const namespace = mcpNamespace(name);
				const existing = servers.get(namespace);
				if (existing && existing.name !== name) {
					errors.push(`${projectFile}: server "${name}" conflicts with "${existing.name}"`);
					continue;
				}
				// SDK 用 url 选择 HTTP 重试。地址只用于展示，空认证头让宿主不接管远端 OAuth。
				const endpoint = transport === "http" ? { url: `worker:${name}`, headers: { Authorization: "" } } : { command: name };
				servers.set(namespace, { name, scope: "project", source: projectFile, config: { ...endpoint, ...presentation } });
			}
			return { ...global, ...project, servers: [...servers.values()], errors };
		},
		createTransport(entry, cwd, auth) {
			return entry.scope === "project" ? new ProjectMcpTransport(remote, entry.name, "url" in entry.config) : createDefaultTransport(entry, cwd, auth);
		},
		updateConfig(entry, patch) {
			if (entry.scope === "project") throw new Error(`远端 MCP 配置只读，请在远端编辑 ${projectFile}`);
			updateMcpServerConfig(entry.source, entry.name, patch);
		},
	} satisfies WorkspaceMcp;
}
