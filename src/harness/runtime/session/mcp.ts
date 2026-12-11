import { join } from "node:path";
import type { McpCatalogTools } from "../../workspace/mcp/tools.ts";
import { getAgentDir } from "../../session/paths.ts";
import { builtinSource } from "../../tool-loadout/builtin-source.ts";
import type { WorkspaceMcp } from "../../workspace/mcp.ts";
import { connectSessionMcp, type McpContext, type SessionMcp } from "../../workspace/mcp/session.ts";
import { McpToolSelection } from "../../workspace/mcp/selection.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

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
		this.current = connectSessionMcp(this.workspace, config, { ...catalog, registerTool: tools.register }, {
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

	rendererLabel(name: string) {
		const match = this.current && /^mcp__(.+?)__(.+)$/.exec(name);
		return match ? `${match[1]}/${match[2]}` : undefined;
	}

	async close() {
		const current = this.current;
		this.current = undefined;
		this.tools = undefined;
		await current?.close();
	}
}
