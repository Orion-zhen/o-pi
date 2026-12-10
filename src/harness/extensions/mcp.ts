import { createMcpExtension, type ExtensionFactory, type LoadedMcpConfig, type McpServerConfig, type ToolNamespace } from "@earendil-works/pi-coding-agent";
import { mcpNamespace, mcpServerSummary } from "@earendil-works/pi-mcp";
import type { WorkspaceMcp } from "../workspace/mcp.ts";
import { canDeclareTool, isIndirectExposure, isSearchableTool, pendingMcpNamespaces } from "../tool-loadout/search.ts";

function discoverySection(servers: ReadonlyMap<string, string>, mode: "codemode" | "tool_search"): string | undefined {
	if (!servers.size) return;
	let section = mode === "codemode" ? 'Discover MCP tools with api("namespace") inside codemode:' : "Discover MCP tools with tool_search:";
	const entries = [...servers].sort(([a], [b]) => a.localeCompare(b));
	const namesLength = entries.reduce((length, [name]) => length + name.length + 3, section.length);
	const summaryLimit = Math.min(250, Math.floor((4096 - namesLength) / entries.length) - 2);
	for (const [index, [name, summary]] of entries.entries()) {
		const description = summaryLimit > 0 ? summary.slice(0, summaryLimit) : "";
		const line = `\n- ${name}${description ? `: ${description}` : ""}`;
		const omitted = `\n- ... ${entries.length - index} more`;
		if (namesLength > 4096 && section.length + line.length + omitted.length > 4096) return section + omitted;
		section += line;
	}
	return section;
}

export function createModeMcpExtension(options: WorkspaceMcp): ExtensionFactory {
	return (pi) => {
		let loaded: LoadedMcpConfig;
		const published = new WeakSet<ToolNamespace>();
		const pending = new Map<string, string>();
		const scriptOnly = new Set<string>();
		// 注册表返回配置副本。同名服务更换连接配置后也需要重新发现。
		let configs = new Map<string, string>();
		function syncServers(servers: readonly { name: string; config: McpServerConfig }[]) {
			const entries = new Map([...servers, ...loaded.servers].map(({ name, config }) => [mcpNamespace(name), config]));
			const next = new Map<string, string>();
			for (const [name, config] of entries) {
				if (config.enabled === false || ![config.exposure ?? "codemode", ...Object.values(config.toolExposure ?? {})].some(isIndirectExposure)) continue;
				const signature = JSON.stringify(config);
				next.set(name, signature);
				if (configs.get(name) !== signature) pending.set(name, mcpServerSummary(config.description, undefined));
			}
			for (const name of pending.keys()) if (!next.has(name)) pending.delete(name);
			configs = next;
		}
		pi.on("session_start", async (_event, ctx) => {
			try { loaded = await options.loadConfig(ctx); }
			catch (error) { loaded = { servers: [], errors: [String(error)] }; }
			syncServers(pi.getMcpServers());
			pendingMcpNamespaces.set(ctx.sessionManager, pending);
		});
		pi.on("mcp_servers_change", ({ servers }, ctx) => {
			if (pendingMcpNamespaces.has(ctx.sessionManager)) syncServers(servers);
		});
		pi.on("session_shutdown", (_event, ctx) => { pendingMcpNamespaces.delete(ctx.sessionManager); });

		// 脚本目录已经生成。保留此刻未发布工具的服务，不受 SDK 等待直接工具的影响。
		let scriptSection: string | undefined;
		pi.on("before_agent_start", () => {
			scriptSection = pi.getActiveTools().includes("codemode") ? discoverySection(pending, "codemode") : undefined;
		});
		createMcpExtension({ ...options, loadConfig: () => ({ ...loaded, autoEnableCodemode: false }) })({
			...pi,
			registerTool(tool) {
				// SDK 为每次目录发布创建命名空间对象。撤回旧工具时沿用旧对象。
				if (tool.namespace && !published.has(tool.namespace)) {
					published.add(tool.namespace);
					pending.delete(tool.namespace.name);
				}
				if (canDeclareTool(tool)) {
					scriptOnly.delete(tool.name);
					pi.registerTool(tool);
				} else {
					scriptOnly.add(tool.name);
					// SDK 可以从历史恢复激活状态，即使服务现在返回了不同的参数。
					pi.registerTool({ ...tool, prepareLoadout: () => ({ hiddenDeclarations: [tool.name] }) });
				}
			},
			setActiveTools(names) {
				pi.setActiveTools(pi.getActiveTools().includes("tool_search") ? names : names.filter(name => name !== "tool_search"));
			},
		});
		pi.on("tool_call", (event, ctx) => {
			if (event.parentToolCallId === undefined && scriptOnly.has(event.toolName)) return { block: true, reason: "Call this tool from codemode." };
			if (event.toolName === "tool_search" && !ctx.signal?.aborted) pending.clear();
		});
		pi.on("before_agent_start", ({ systemPromptOptions: { sections } }) => {
			const active = new Set(pi.getActiveTools());
			let section = scriptSection;
			if (!active.has("codemode") && active.has("tool_search")) {
				const searchable = new Map(pending);
				for (const tool of pi.getAllTools()) {
					if (tool.namespace?.name.startsWith("mcp__") && !active.has(tool.name) && isSearchableTool(tool))
						searchable.set(tool.namespace.name, mcpServerSummary(tool.namespace.description, tool.namespace.instructions));
				}
				section = discoverySection(searchable, "tool_search");
			}
			if (section) sections.mcp_servers = section;
			else delete sections.mcp_servers;
		});
	};
}
