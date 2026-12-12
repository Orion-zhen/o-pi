import { ModelsError } from "@earendil-works/pi-ai";
import { builtinEnabled } from "./catalog.ts";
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
		if (!builtinEnabled(this.session, "mcp")) return;
		const config = await Promise.resolve().then(() => this.workspace.loadConfig({ cwd, isProjectTrusted: () => settingsManager.isProjectTrusted() }))
			.catch((error: unknown) => ({ servers: [], errors: [String(error)] }));
		// 每次服务发布或切换选择后，一次性更新整个目录，包括空目录。
		const changed = () => {
			loadout.refreshRegistry();
			this.presentation.changed();
		};
		const tools = new McpToolSelection({
			registerTool: definition => loadout.stageMcpTool(definition),
			appendEntry: (type, data) => this.session.appendEntry(type, data),
		}, changed);
		this.tools = tools;
		this.current = connectSessionMcp(this.workspace, config, loadout, {
			cwd, selection: tools, ui: this.presentation.ui, notices: settingsManager.notices.mcp,
			changed,
			pendingChanged: () => {
				loadout.refreshSearch();
				this.presentation.changed();
			},
			async providerToken(provider) {
				try { return (await modelRuntime.getAuth(provider))?.auth.apiKey; }
				catch (error) {
					// SDK 把底层异常文本附在消息中，可能包含凭据或响应正文。
					throw new Error(error instanceof ModelsError && error.code === "oauth"
						? "Provider OAuth authentication failed." : "Could not resolve provider credentials.");
				}
			},
		}, this.presentation.openUrl);
		tools.restore(sessionManager);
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
