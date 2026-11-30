import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mcpNamespace, parseJsonRpcMessage, type JsonRpcMessage, type McpTransport } from "@earendil-works/pi-mcp";
import { DEFAULT_MAX_MESSAGE_BYTES, TransportEvents } from "../../../../node_modules/@earendil-works/pi-mcp/dist/transports/transport.js";
import { createDefaultTransport } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { updateMcpServerConfig } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { sessionMcpConfig, type WorkspaceMcp } from "../../extensions/mcp.ts";
import type { McpCatalog } from "../../workspace/mcp.ts";
import type { SshSession } from "./session.ts";

/** 只转发 SDK 消息。worker 按服务名在工作区创建真正的传输。 */
class ProjectMcpTransport extends TransportEvents implements McpTransport {
	private readonly id = randomUUID();
	private readonly lifetime = new AbortController();
	private finished?: Promise<void>;

	constructor(private readonly ssh: SshSession, private readonly name: string) { super(); }
	start() {
		const ready = Promise.withResolvers<void>();
		this.finished = this.ssh.collect(["mcp", ["open", this.id, this.name]], DEFAULT_MAX_MESSAGE_BYTES, this.lifetime.signal, bytes => {
			if (!bytes.length) ready.resolve();
			else this.emitMessage(parseJsonRpcMessage(JSON.parse(bytes.toString())));
		}).then(() => { ready.reject(new Error("Project MCP connection closed")); }, error => {
			ready.reject(error);
			if (!this.lifetime.signal.aborted) this.emitError(error);
		}).finally(() => this.emitClose());
		return ready.promise;
	}
	async send(message: JsonRpcMessage, { signal }: { signal?: AbortSignal } = {}) {
		await this.ssh.request(["mcp", ["send", this.id, message]], undefined, signal);
	}
	setProtocolVersion(version: string) {
		void this.ssh.request(["mcp", ["version", this.id, version]]).catch(error => this.emitError(error));
	}
	async close() { this.lifetime.abort(); await this.finished; }
}

type McpContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

export function sshMcp(ssh: SshSession, projectFile: string, trusted: (ctx: McpContext) => boolean) {
	return {
		async loadConfig(ctx: McpContext) {
			const global = sessionMcpConfig(ctx, false);
			if (!trusted(ctx)) return global;
			const { bytes } = await ssh.collect(["mcp", ["catalog"]], DEFAULT_MAX_MESSAGE_BYTES);
			const project: McpCatalog = JSON.parse(bytes.toString());
			const servers = new Map(global.servers.map(entry => [mcpNamespace(entry.name), entry]));
			const errors = [...global.errors, ...project.errors];
			for (const { name, presentation } of project.servers) {
				const namespace = mcpNamespace(name);
				const existing = servers.get(namespace);
				if (existing && existing.name !== name) {
					errors.push(`${projectFile}: server "${name}" conflicts with "${existing.name}"`);
					continue;
				}
				servers.set(namespace, { name, scope: "project", source: projectFile, config: { command: name, ...presentation } });
			}
			return { ...global, ...project, servers: [...servers.values()], errors };
		},
		createTransport(entry, cwd, auth) {
			return entry.scope === "project" ? new ProjectMcpTransport(ssh, entry.name) : createDefaultTransport(entry, cwd, auth);
		},
		updateConfig(entry, patch) {
			if (entry.scope === "project") throw new Error(`远端 MCP 配置只读，请在远端编辑 ${projectFile}`);
			updateMcpServerConfig(entry.source, entry.name, patch);
		},
	} satisfies WorkspaceMcp;
}
