import { ModelsError } from "@earendil-works/pi-ai";
import { builtinEnabled } from "./catalog.ts";
import { isMcpToolName, type WorkspaceMcp } from "../../tools/mcp/workspace.ts";
import { connectSessionMcp, type McpContext, type SessionMcp } from "../../tools/mcp/session.ts";
import type { LoadedMcpConfig } from "../../tools/mcp/types.ts";
import { McpToolSelection } from "../../tools/mcp/catalog/selection.ts";
import type { McpDefinition } from "../../tools/mcp/catalog/definition.ts";
import type { SessionEntry } from "../history/types.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export interface McpPresentation {
	ui: McpContext["ui"];
	changed(): void;
	openUrl(url: string): void;
}

export class WorkspaceMcpRuntime {
	current: SessionMcp | undefined;
	readonly catalog = new Map<string, McpDefinition>();
	constructor(private session: WorkspaceSession, private workspace: WorkspaceMcp, private presentation: McpPresentation) {}

	private updateCatalog(selection: McpToolSelection) {
		this.catalog.clear();
		for (const tool of selection.definitions()) this.catalog.set(tool.name, tool);
	}

	restore(branch: readonly SessionEntry[]) {
		if (!this.current) return;
		this.current.selection.restore(branch);
		this.updateCatalog(this.current.selection);
	}

	async start() {
		const { cwd, loadout, settingsManager, sessionManager, modelRuntime } = this.session;
		const assigned = this.session.selection.assigned;
		if (assigned && !assigned.some(name => isMcpToolName(name) || name === "tool_search" || name === "codemode")) return;
		if (!builtinEnabled(this.session, "mcp")) return;
		let config: LoadedMcpConfig;
		try { config = await this.workspace.loadConfig({ cwd, isProjectTrusted: () => settingsManager.isProjectTrusted() }); }
		catch (error) { config = { servers: [], errors: [String(error)] }; }
		const changed = () => {
			this.updateCatalog(tools);
			this.session.selection.refreshMcp();
			this.presentation.changed();
		};
		const tools = new McpToolSelection(this.session, changed);
		tools.restore(sessionManager.getBranch());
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
		loadout.refreshSearch();
	}

	async close() {
		const current = this.current;
		this.current = undefined;
		this.catalog.clear();
		await current?.close();
	}
}
