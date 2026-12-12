import { join } from "node:path";
import type { McpCatalogTools } from "../../tools/mcp/catalog/tools.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { builtinSource } from "../../tools/discovery/builtin-source.ts";
import { isMcpToolName, type WorkspaceMcp } from "../../tools/mcp/workspace.ts";
import { connectSessionMcp, type McpContext, type SessionMcp } from "../../tools/mcp/session.ts";
import { McpToolSelection } from "../../tools/mcp/catalog/selection.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export interface McpPresentation {
	ui: McpContext["ui"];
	changed(): void;
	openConfig(): void;
	openUrl(url: string): void;
}

export class WorkspaceMcpRuntime {
	current: SessionMcp | undefined;
	tools: McpToolSelection | undefined;
	constructor(private session: WorkspaceSession, private workspace: WorkspaceMcp, private presentation: McpPresentation) {}

	async start() {
		const { cwd, loadout, settingsManager, sessionManager, modelRuntime } = this.session;
		const assigned = this.session.tools.assignedTools;
		if (assigned && !assigned.some(name => isMcpToolName(name) || name === "tool_search" || name === "codemode")) return;
		const source = builtinSource("mcp", settingsManager.getGlobalSettings().extensions ?? [], settingsManager.getProjectSettings().extensions ?? [], getAgentDir(), join(cwd, ".pi"));
		if (!source) return;
		const config = await Promise.resolve().then(() => this.workspace.loadConfig({ cwd, isProjectTrusted: () => settingsManager.isProjectTrusted() }))
			.catch((error: unknown) => ({ servers: [], errors: [String(error)] }));
		const catalog = { getActiveTools: () => loadout.getActiveToolNames(), setActiveTools: (names: string[]) => loadout.setActiveToolsByName(names), getAllTools: () => loadout.getAllTools() };
		const registerTool: McpCatalogTools["registerTool"] = definition => loadout.stageMcpTool(definition, source);
		// 每次服务发布或切换选择后，一次性更新整个目录，包括空目录。
		const changed = () => {
			loadout.refreshRegistry();
			this.presentation.changed();
		};
		const tools = new McpToolSelection({ registerTool, appendEntry: (type, data) => this.session.appendEntry(type, data) }, changed, config);
		this.tools = tools;
		tools.restore(sessionManager);
		this.current = connectSessionMcp(this.workspace, config, { ...catalog, registerTool: definition => tools.register(definition) }, {
			cwd, sessionManager, selection: tools, ui: this.presentation.ui,
			changed,
			providerToken: provider => modelRuntime.getApiKeyForProvider(provider),
		}, this.presentation.openUrl);
	}

	get command() {
		const current = this.current;
		if (current) return { name: "mcp", description: "Manage MCP servers: sign in, reconnect, enable or disable, and change exposure",
			getArgumentCompletions: current.complete, handler: (args: string) => args.trim() ? current.command(args) : this.presentation.openConfig() };
	}

	async close() {
		const current = this.current;
		this.current = undefined;
		this.tools = undefined;
		await current?.close();
	}
}
