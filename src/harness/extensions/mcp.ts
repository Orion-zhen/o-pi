import { createMcpExtension, getAgentDir, type ExtensionContext, type ExtensionFactory, type McpExtensionOptions, type ToolInfo } from "@earendil-works/pi-coding-agent";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { loadMcpConfig } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { isSearchableTool, pendingMcpNamespaces } from "../tool-search/loadout.ts";

/** 从实际开放的 MCP 工具生成摘要，不复制连接状态，也不解析上游提示词。 */
function serverSummary(tools: readonly ToolInfo[]): string {
	const namespaces = new Map<string, string>();
	for (const tool of tools) {
		const namespace = tool.namespace;
		if (!isSearchableTool(tool) || !namespace?.name.startsWith("mcp__")) continue;
		const summary = (namespace.description ?? namespace.instructions ?? "").trim().split(/\r?\n/)[0]?.slice(0, 250);
		namespaces.set(namespace.name, `- ${namespace.name}${summary ? `: ${summary}` : ""}`);
	}
	const lines: string[] = [];
	let length = 0;
	for (const [, line] of [...namespaces].sort(([a], [b]) => a.localeCompare(b))) {
		if (length + line.length + 1 > 4096) break;
		lines.push(line);
		length += line.length + 1;
	}
	return lines.join("\n");
}

/** 三端复用原生 MCP，仅接管发现入口和模型可见摘要。 */
export interface WorkspaceMcp extends Omit<McpExtensionOptions, "loadConfig"> {
	loadConfig(ctx: ExtensionContext): ReturnType<typeof sessionMcpConfig> | Promise<ReturnType<typeof sessionMcpConfig>>;
}

export function createModeMcpExtension(options: WorkspaceMcp): ExtensionFactory {
	return (pi) => {
		// 首轮不会等间接工具连接。记录配置中仍未发布工具的服务，搜索时由 SDK 等待。
		const undiscovered = new Set<string>();
		let loaded: ReturnType<typeof sessionMcpConfig>;
		pi.on("session_start", async (_event, ctx) => {
			try { loaded = await options.loadConfig(ctx); }
			catch (error) { loaded = { servers: [], errors: [String(error)] }; }
		});
		createMcpExtension({
			...options,
			loadConfig(ctx) {
				const servers = new Map([...pi.getMcpServers(), ...loaded.servers].map(({ name, config }) => [mcpNamespace(name), config]));
				undiscovered.clear();
				for (const [name, config] of servers) {
					if (config.enabled === false) continue;
					const exposures = [config.exposure ?? "codemode", ...Object.values(config.toolExposure ?? {})];
					if (exposures.some(exposure => exposure === "codemode" || exposure === "deferred")) undiscovered.add(name);
				}
				pendingMcpNamespaces.set(ctx.sessionManager, undiscovered);
				return loaded;
			},
		})({
			...pi,
			registerTool(tool) {
				if (tool.namespace) undiscovered.delete(tool.namespace.name);
				pi.registerTool(tool);
			},
			setActiveTools(names) {
				// MCP 只能改变自己的工具集合，不能将普通会话切换为脚本模式。
				const active = pi.getActiveTools();
				pi.setActiveTools(names.filter((name) => (name !== "codemode" && name !== "tool_search") || active.includes(name)));
			},
		});
		pi.on("tool_call", (event, ctx) => {
			// 原生搜索钩子已等完所有连接；空目录和连接失败的服务也已尝试。
			if (event.toolName === "tool_search" && !ctx.signal?.aborted) undiscovered.clear();
		});
		pi.on("session_shutdown", () => undiscovered.clear());
		pi.on("before_agent_start", (event) => {
			const summary = serverSummary(pi.getAllTools());
			if (summary) event.systemPromptOptions.sections.mcp_servers = summary;
			else delete event.systemPromptOptions.sections.mcp_servers;
		});
	};
}

export function sessionMcpConfig(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">, projectTrusted = ctx.isProjectTrusted()) {
	return loadMcpConfig({ agentDir: getAgentDir(), cwd: ctx.cwd, projectTrusted });
}
