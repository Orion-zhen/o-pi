import { join } from "node:path";
import type { ExtensionContext, LoadedMcpConfig } from "@earendil-works/pi-coding-agent";
import { mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import type { McpServerConnection, McpServerLog } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { getAgentDir } from "../../session/paths.ts";
import { canDeclareTool, isIndirectExposure, isSearchableTool, pendingMcpNamespaces } from "../../tool-loadout/search.ts";
import { mcpResourceTools as resourceTools, type WorkspaceMcp } from "../mcp.ts";
import { completeMcp, manageMcp } from "./command.ts";
import { discoverySection } from "./discovery.ts";
import { configuredExposures, describeState, errorMessage, isDemoted, isEnabled, type McpServer } from "./server.ts";
import type { McpCatalogTools } from "./tools.ts";

const comparable = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 每次装配独立持有连接、命名空间与登录任务。重载关闭旧实例后才发布新目录。 */
export interface McpContext {
	cwd: string;
	sessionManager: ExtensionContext["sessionManager"];
	ui: Pick<ExtensionContext["ui"], "notify" | "input" | "select">;
	providerToken(provider: string): Promise<string | undefined>;
}
export function connectSessionMcp(options: WorkspaceMcp, loaded: LoadedMcpConfig, catalog: McpCatalogTools, ctx: McpContext, openUrl: (url: string) => void) {
	const servers: McpServer[] = loaded.servers.map(entry => ({ entry }));
	const lifetime = new AbortController();
	const { signal } = lifetime;
	const pending = new Map<string, string>();
	for (const { entry } of servers) {
		if (entry.config.enabled !== false && [...configuredExposures(entry)].some(isIndirectExposure)) pending.set(mcpNamespace(entry.name), mcpServerSummary(entry.config.description, undefined));
	}
	pendingMcpNamespaces.set(ctx.sessionManager, pending);
	const scriptOnly = new Set<string>();
	const published = new WeakSet<object>();
	const toolOwners = new Map<string, string>();
	const publishing: McpCatalogTools = { ...catalog, registerTool(tool) {
		if (tool.namespace && !published.has(tool.namespace)) { pending.delete(tool.namespace.name); published.add(tool.namespace); }
		if (canDeclareTool(tool)) { scriptOnly.delete(tool.name); catalog.registerTool(tool); }
		else { scriptOnly.add(tool.name); catalog.registerTool({ ...tool, prepareLoadout: () => ({ hiddenDeclarations: [tool.name] }) }); }
	} };
	let store = options.credentials;
	let log: McpServerLog | undefined;
	const signedOut = new Map<McpServerConnection, string>();
	const tokens = (c: McpServerConnection) => JSON.stringify(c.oauthUrl && store?.tokens(c.name, c.oauthUrl) || null);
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
			const [api, { connectionTools }] = await Promise.all([import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js"), import("./tools.ts")]);
			return { api, registerTools: connectionTools(servers, publishing, toolOwners) };
		});
		const starting = enabled.map(server => {
			const ready = runtime.then(async ({ api, registerTools }) => {
				if (signal.aborted) return;
				const connection = new api.McpServerConnection({ entry: server.entry, cwd: ctx.cwd, createTransport: options.createTransport ?? api.createDefaultTransport,
					credentials: store ??= new api.McpOAuthCredentialStore(), log: log ??= new api.McpServerLog(options.logPath ?? join(getAgentDir(), "mcp.log")),
					providerToken: ctx.providerToken, onTools: c => { if (!signal.aborted) registerTools(c); },
					onChange: c => { if (signal.aborted || c.state !== "needs-auth") signedOut.delete(c); else if (!signedOut.has(c)) signedOut.set(c, tokens(c)); },
				});
				server.connection = connection;
				await connection.getClient().catch(() => {});
			});
			server.ready = ready.catch(() => {});
			return ready;
		});
		void Promise.all(starting).then(report, error => { if (!signal.aborted) ctx.ui.notify(`MCP failed to load: ${errorMessage(error)}`, "error"); });
	}
	let waited = false;
	const commands = new Set<Promise<void>>();
	function section(script: string | undefined) {
		const active = new Set(catalog.getActiveTools());
		if (active.has("codemode") || !active.has("tool_search")) return script;
		const searchable = new Map(pending);
		for (const t of catalog.getAllTools()) if (t.namespace?.name.startsWith("mcp__") && !active.has(t.name) && isSearchableTool(t)) searchable.set(t.namespace.name, mcpServerSummary(t.namespace.description, t.namespace.instructions));
		return discoverySection(searchable, "tool_search");
	}
	const scriptSection = () => catalog.getActiveTools().includes("codemode") ? discoverySection(pending, "codemode") : undefined;
	return {
		preview: () => section(scriptSection()),
		async prepare(cancel: AbortSignal) {
			const script = scriptSection();
			if (!waited) {
				waited = true;
				const direct = enabled.filter(s => configuredExposures(s.entry).has("direct"));
				if (direct.length) {
					const timeout = AbortSignal.timeout(options.startupWaitMs ?? 10_000);
					await waitForServers(direct, AbortSignal.any([cancel, signal, timeout]));
					if (timeout.aborted && !signal.aborted && !cancel.aborted) ctx.ui.notify("MCP servers are still connecting; their tools become available once connected.", "info");
				}
			}
			checkDiscovery();
			return section(script);
		},
		async beforeCall(name: string, args: Record<string, unknown>, parent: string | undefined, cancel: AbortSignal | undefined) {
			const tool = catalog.getAllTools().find(t => t.name === name);
			const reach = tool?.reachesTools?.(args), owner = toolOwners.get(name)?.split("\0", 1)[0];
			const waiting = enabled.filter(s => reach === "all" || reach?.some(word => comparable(word).includes(comparable(mcpNamespace(s.entry.name)))) || resourceTools.has(name) || s.entry.name === owner);
			await waitForServers(waiting, cancel ? AbortSignal.any([cancel, signal]) : signal);
			if (parent === undefined && scriptOnly.has(name)) return { block: true, reason: "Call this tool from codemode." };
			if (name === "tool_search" && !cancel?.aborted) pending.clear();
		},
		async turnStart() {
			const changed = [...signedOut].filter(([c, before]) => tokens(c) !== before);
			for (const [c] of changed) signedOut.delete(c);
			if (changed.length) { await Promise.allSettled(changed.map(([c]) => c.reconnect())); checkDiscovery(); }
		},
		complete: (prefix: string) => completeMcp(servers, prefix),
		async command(args: string) {
			const task = manageMcp(servers, args, ctx.ui, signal, () => { if (!store) throw new Error("没有已打开的 MCP 凭据存储。"); return store; }, openUrl);
			commands.add(task);
			try { await task; } finally { commands.delete(task); }
		},
		async close() {
			lifetime.abort(); pendingMcpNamespaces.delete(ctx.sessionManager);
			await Promise.allSettled([...commands, ...servers.flatMap(s => [s.ready, s.connection?.close()])]);
		},
	};
}

async function waitForServers(servers: McpServer[], signal: AbortSignal) {
	while (servers.length && !signal.aborted) {
		const ready = servers.map(s => s.ready);
		const stopped = Promise.withResolvers<void>();
		const stop = () => stopped.resolve();
		signal.addEventListener("abort", stop, { once: true });
		try { await Promise.race([Promise.all(ready), stopped.promise]); }
		finally { signal.removeEventListener("abort", stop); }
		if (servers.every((s, i) => s.ready === ready[i])) break;
	}
}

export type SessionMcp = ReturnType<typeof connectSessionMcp>;
