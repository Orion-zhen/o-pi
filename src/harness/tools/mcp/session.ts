import { join } from "node:path";
import type { LoadedMcpConfig } from "./types.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import { mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import type { McpOAuthCredentialStore, McpServerConnection, McpServerLog } from "./client/connection.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { isSearchableTool, pendingMcpNamespaces } from "../discovery/search.ts";
import { mcpResourceTools as resourceTools, type WorkspaceMcp } from "./workspace.ts";
import { completeMcp, McpCommands } from "./command.ts";
import { discoverySection } from "./catalog/discovery.ts";
import { configuredExposures, describeState, errorMessage, isDemoted, isEnabled, waitForServers, type McpServer } from "./server.ts";
import type { McpToolSelection } from "./catalog/selection.ts";
import type { McpCatalogTools } from "./catalog/tools.ts";

const comparable = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 每次装配独立持有连接、命名空间与登录任务。重载关闭旧实例后才发布新目录。 */
export interface McpContext {
	cwd: string;
	sessionManager: SessionManager;
	selection: McpToolSelection;
	ui: {
		notify(text: string, level: "info" | "warning" | "error"): void;
		input(title: string, placeholder: string, options: { signal: AbortSignal }): Promise<string | undefined>;
		select(title: string, items: string[], options: { signal: AbortSignal }): Promise<string | undefined>;
	};
	changed(): void;
	providerToken(provider: string): Promise<string | undefined>;
}
export function connectSessionMcp(options: WorkspaceMcp, loaded: LoadedMcpConfig, catalog: McpCatalogTools, ctx: McpContext, openUrl: (url: string) => void) {
	const servers: McpServer[] = loaded.servers.map(entry => ({ entry }));
	const lifetime = new AbortController();
	const { signal } = lifetime;
	const { pending } = ctx.selection;
	pendingMcpNamespaces.set(ctx.sessionManager, pending);
	const toolOwners = new Map<string, string>();
	let store: McpOAuthCredentialStore | undefined;
	let log: McpServerLog | undefined;
	const signedOut = new Map<McpServerConnection, string>();
	const tokens = (c: McpServerConnection) => JSON.stringify(c.oauthUrl && c.credentials.tokens(c.name, c.oauthUrl) || null);
	let warned = false;
	const checkDiscovery = () => {
		if (warned) return;
		const exposures = new Set(servers.filter(isEnabled).flatMap(s => [...configuredExposures(s.entry), ...(s.connection?.tools.some(t => isDemoted(s.entry, t)) ? ["codemode"] : [])]));
		if (!exposures.has("codemode") && !exposures.has("deferred")) return;
		const tools = catalog.getAllTools().filter(t => t.reachesTools), active = catalog.getActiveTools();
		const script = tools.some(t => t.name === "codemode");
		if (script && active.includes("codemode") || tools.some(t => t.name === "tool_search") && (active.includes("tool_search") || exposures.has("deferred"))) return;
		warned = true;
		ctx.ui.notify(`MCP tools are only reachable from the codemode or tool_search tool, but neither is active${script && exposures.has("codemode") ? " (autoEnableCodemode is false)" : ""}; they cannot be called.`, "warning");
	};
	checkDiscovery();
	const enabled = servers.filter(isEnabled);
	const report = () => {
		if (signal.aborted) return;
		const problems = loaded.errors.map(error => `config: ${error}`);
		for (const s of servers) {
			if (s.connection?.state === "needs-auth" || s.connection?.state === "failed") problems.push(`${s.entry.name}: ${describeState(s)}`);
			const demoted = s.connection?.tools.filter(tool => isDemoted(s.entry, tool));
			if (demoted?.length) problems.push(`${s.entry.name}: ${demoted.map(t => t.name).join(", ")} only reachable from codemode (parameter names providers reject)`);
		}
		if (problems.length) ctx.ui.notify(`MCP servers need attention:\n${problems.map(p => `  ${p}`).join("\n")}\nRun /mcp to fix.`, "warning");
	};
	if (!enabled.length) report();
	else {
		const runtime = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
			const [api, { connectionTools }] = await Promise.all([import("./client/connection.ts"), import("./catalog/tools.ts")]);
			return { api, registerTools: connectionTools(servers, catalog, toolOwners) };
		});
		const starting = enabled.map(server => {
			const ready = runtime.then(async ({ api, registerTools }) => {
				if (signal.aborted) return;
				const connection = new api.McpServerConnection({ entry: server.entry, cwd: ctx.cwd, createTransport: options.createTransport ?? api.createDefaultTransport,
					credentials: store ??= new api.McpOAuthCredentialStore(), log: log ??= new api.McpServerLog(join(getAgentDir(), "mcp.log")),
					providerToken: ctx.providerToken, onTools: c => { if (!signal.aborted) { ctx.selection.discovered(c.name); registerTools(c); ctx.changed(); } },
					onChange: c => { if (signal.aborted || c.state !== "needs-auth") signedOut.delete(c); else if (!signedOut.has(c)) signedOut.set(c, tokens(c)); },
				});
				server.connection = connection;
				await connection.getClient().catch(() => {
					if (!signal.aborted) { ctx.selection.discovered(connection.name); ctx.changed(); }
				});
			});
			server.ready = ready.catch(() => {});
			return ready;
		});
		void Promise.all(starting).then(report, error => { if (!signal.aborted) ctx.ui.notify(`MCP failed to load: ${errorMessage(error)}`, "error"); });
	}
	let waited = false;
	const commands = new McpCommands(servers, ctx.ui, signal, openUrl);
	function section() {
		const active = new Set(catalog.getActiveTools());
		if (active.has("codemode")) return discoverySection(pending, "codemode");
		if (!active.has("tool_search")) return;
		const searchable = new Map(pending);
		for (const t of catalog.getAllTools()) if (t.namespace?.name.startsWith("mcp__") && !active.has(t.name) && isSearchableTool(t)) searchable.set(t.namespace.name, mcpServerSummary(t.namespace.description, t.namespace.instructions));
		return discoverySection(searchable, "tool_search");
	}
	return {
		section,
		async prepare(cancel: AbortSignal) {
			if (!waited) {
				waited = true;
				const direct = enabled.filter(s => configuredExposures(s.entry).has("direct"));
				if (direct.length) {
					const timeout = AbortSignal.timeout(10_000);
					await waitForServers(direct, AbortSignal.any([cancel, signal, timeout]));
					if (timeout.aborted && !signal.aborted && !cancel.aborted) ctx.ui.notify("MCP servers are still connecting; their tools become available once connected.", "info");
				}
			}
			checkDiscovery();
		},
		async beforeCall(name: string, args: Record<string, unknown>, cancel: AbortSignal | undefined) {
			const tool = catalog.getAllTools().find(t => t.name === name);
			const reach = tool?.reachesTools?.(args), owner = toolOwners.get(name)?.split("\0", 1)[0];
			const waiting = enabled.filter(s => reach === "all" || reach?.some(word => comparable(word).includes(comparable(mcpNamespace(s.entry.name)))) || resourceTools.has(name) || s.entry.name === owner);
			await waitForServers(waiting, cancel ? AbortSignal.any([cancel, signal]) : signal);
		},
		async turnStart() {
			const changed = [...signedOut].filter(([c, before]) => tokens(c) !== before);
			for (const [c] of changed) signedOut.delete(c);
			if (changed.length) { await Promise.allSettled(changed.map(([c]) => c.reconnect())); checkDiscovery(); }
		},
		complete: (prefix: string) => completeMcp(servers, prefix),
		command: (args: string) => commands.run(args),
		cancelLogin: () => commands.cancelLogin(),
		async close() {
			lifetime.abort(); pendingMcpNamespaces.delete(ctx.sessionManager);
			await Promise.allSettled([commands.settle(), ...servers.flatMap(s => [s.ready, s.connection?.close()])]);
		},
	};
}

export type SessionMcp = ReturnType<typeof connectSessionMcp>;
