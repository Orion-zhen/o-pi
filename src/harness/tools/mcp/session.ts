import { join } from "node:path";
import type { LoadedMcpConfig } from "./types.ts";
import type { ToolSelection } from "../discovery/directory.ts";
import { mcpServerSummary } from "@earendil-works/pi-mcp";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isIndirectExposure, isSearchableTool } from "../discovery/search.ts";
import { mcpResourceTools as resourceTools, type WorkspaceMcp } from "./workspace.ts";
import { completeMcp, McpCommands } from "./command.ts";
import { discoverySection, serverNamespace } from "./catalog/discovery.ts";
import { configuredExposures, describeState, errorMessage, isDemoted, isEnabled, reconnect, waitForNamespace, waitForServers, type McpServer, type StartedServer } from "./server.ts";
import type { McpToolSelection } from "./catalog/selection.ts";

/** 每次装配独立持有连接、命名空间与登录任务。重载关闭旧实例后才发布新目录。 */
export interface McpContext {
	cwd: string;
	selection: McpToolSelection;
	notices: boolean;
	ui: {
		notify(text: string, level: "info" | "warning" | "error"): void;
		input(title: string, placeholder: string, options: { signal: AbortSignal }): Promise<string | undefined>;
		select(title: string, items: string[], options: { signal: AbortSignal }): Promise<string | undefined>;
	};
	changed(): void;
	pendingChanged(): void;
	providerToken(provider: string): Promise<string | undefined>;
}
export function connectSessionMcp(options: WorkspaceMcp, loaded: LoadedMcpConfig, catalog: ToolSelection, ctx: McpContext, openUrl: (url: string) => void) {
	const servers: McpServer[] = loaded.servers.map(entry => ({ entry, exposures: configuredExposures(entry) }));
	const enabled = servers.filter(isEnabled);
	const direct = enabled.filter(s => s.exposures.has("direct"));
	const indirect = enabled.filter(s => s.exposures.values().some(isIndirectExposure));
	const lifetime = new AbortController();
	const { signal } = lifetime;
	// 成功时记录令牌快照，读取失败记为 null，文件修复后再连接。
	const signedOut = new Map<StartedServer, string | null>();
	function credentialsChanged(server: StartedServer): boolean {
		const { connection } = server;
		const url = connection.oauthUrl;
		if (connection.state !== "needs-auth" || !url) {
			signedOut.delete(server);
			return false;
		}
		const before = signedOut.get(server);
		let current: string | null;
		try { current = JSON.stringify(connection.credentials.tokens(connection.name, url) ?? null); }
		catch {
			current = null;
			if (ctx.notices && before !== null) ctx.ui.notify(`MCP server "${connection.name}" could not read mcp-auth.json.`, "warning");
		}
		signedOut.set(server, current);
		return before !== undefined && current !== null && before !== current;
	}
	let warned = false;
	const checkDiscovery = () => {
		if (!ctx.notices || warned) return;
		const active = catalog.getActiveToolNames();
		if (active.includes("codemode") || active.includes("tool_search")) return;
		if (!indirect.length && !direct.some(s => s.connection?.tools.some(t => isDemoted(s.entry, t)))) return;
		warned = true;
		ctx.ui.notify("Some MCP tools are unavailable because neither codemode nor tool_search is active.", "warning");
	};
	function isPending({ entry, connection, startupError }: McpServer) {
		if (!ctx.selection.serverEnabled(entry.name)) return false;
		return connection ? connection.state === "connecting" && !connection.tools.length : startupError === undefined;
	}
	function pendingNamespaces() {
		return indirect.filter(isPending).map(server => ({
			...serverNamespace(server.entry), pending: true,
			wait: (cancel: AbortSignal) => waitForNamespace(server, cancel, signal),
		}));
	}
	const report = () => {
		if (signal.aborted) return;
		const problems = loaded.errors.map(error => `config: ${error}`);
		for (const s of servers) {
			if (s.connection?.state === "needs-auth" || s.connection?.state === "failed") problems.push(`${s.entry.name}: ${describeState(s)}`);
			const demoted = s.connection?.tools.filter(tool => isDemoted(s.entry, tool));
			if (demoted?.length) problems.push(`${s.entry.name}: ${demoted.map(t => t.name).join(", ")} only reachable from codemode (parameter names providers reject)`);
		}
		if (ctx.notices && problems.length) ctx.ui.notify(`MCP servers need attention:\n${problems.map(p => `  ${p}`).join("\n")}\nRun /mcp to fix.`, "warning");
	};
	if (!enabled.length) report();
	else {
		const runtime = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
			const [api, { connectionTools }] = await Promise.all([import("./client/connection.ts"), import("./catalog/tools.ts")]);
			return {
				api, registerTools: connectionTools(enabled, catalog, ctx.selection),
				credentials: new api.McpOAuthCredentialStore(), log: new api.McpServerLog(join(getAgentDir(), "mcp.log")),
			};
		});
		const starting = enabled.map(server => {
			server.ready = runtime.then(async ({ api, registerTools, credentials, log }) => {
				if (signal.aborted) return;
				const connection = new api.McpServerConnection({
					entry: server.entry, cwd: ctx.cwd, credentials, log, providerToken: ctx.providerToken,
					createTransport: options.createTransport ?? api.createDefaultTransport,
					onTools() {
						registerTools(started);
						ctx.changed();
					},
					onChange(previous) {
						if (signal.aborted) return;
						credentialsChanged(started);
						if (connection.state === "connected" || connection.tools.length || !indirect.includes(server)) return;
						if (previous !== "connecting" && connection.state !== "connecting") return;
						if (ctx.selection.serverEnabled(server.entry.name)) ctx.pendingChanged();
					},
				});
				const started = Object.assign(server, { connection });
				await connection.getClient();
			}).catch(error => {
				// 连接失败由连接状态报告。装配失败时还没有连接对象。
				if (server.connection || signal.aborted) return;
				server.startupError = errorMessage(error);
				ctx.pendingChanged();
				ctx.ui.notify(`MCP server "${server.entry.name}" failed to load: ${server.startupError}`, "error");
			});
			return server.ready;
		});
		void Promise.all(starting).then(report);
	}
	let waited = false;
	const commands = new McpCommands(servers, ctx.ui, signal, openUrl);
	function section(active: ReadonlySet<string>) {
		const searchable = new Map<string, string>();
		for (const server of indirect.filter(isPending)) {
			const { name, description } = serverNamespace(server.entry);
			searchable.set(name, description ?? "");
		}
		for (const tool of catalog.getAllTools()) {
			const { namespace } = tool;
			if (!namespace?.name.startsWith("mcp__") || active.has(tool.name) || !isSearchableTool(tool)) continue;
			searchable.set(namespace.name, mcpServerSummary(namespace.description, namespace.instructions));
		}
		return discoverySection(searchable);
	}
	return {
		section, pendingNamespaces, hasPending: () => indirect.some(isPending),
		async prepare(cancel: AbortSignal) {
			if (!waited && direct.length) {
				waited = true;
				const timeout = AbortSignal.timeout(10_000);
				await waitForServers(direct, AbortSignal.any([cancel, signal, timeout]));
				if (ctx.notices && timeout.aborted && !signal.aborted && !cancel.aborted) ctx.ui.notify("MCP servers are still connecting; their tools become available once connected.", "info");
			}
			checkDiscovery();
		},
		beforeCall(name: string, cancel: AbortSignal | undefined) {
			const all = name === "tool_search" || resourceTools.has(name);
			const owner = ctx.selection.ownerOf(name);
			if (!all && !owner) return;
			return waitForServers(owner ? [owner.server] : enabled, cancel ? AbortSignal.any([cancel, signal]) : signal);
		},
		async turnStart() {
			if (signal.aborted || !signedOut.size) return;
			const waiting = [];
			for (const server of signedOut.keys()) {
				if (!credentialsChanged(server)) continue;
				reconnect(server);
				if (server.exposures.has("direct")) waiting.push(server.ready);
			}
			await Promise.all(waiting);
			checkDiscovery();
		},
		complete: (prefix: string) => completeMcp(servers, prefix),
		command: (args: string) => commands.run(args),
		cancelLogin: () => commands.cancelLogin(),
		async close() {
			lifetime.abort();
			await Promise.allSettled([commands.settle(), ...servers.flatMap(s => [s.ready, s.connection?.close()])]);
		},
	};
}

export type SessionMcp = ReturnType<typeof connectSessionMcp>;
