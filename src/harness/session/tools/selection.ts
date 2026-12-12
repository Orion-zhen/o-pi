import { isMcpToolName } from "../../tools/mcp/workspace.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import type { HarnessWorkspace } from "../workspace.ts";
import { ToolSelectionController } from "../../tools/defaults/controller.ts";
import { matchingToolPreset, presetIncludes } from "../../tools/defaults/presets.ts";
import { branchToolSelection } from "../../tools/defaults/selection.ts";
import type { ToolDefaults, ToolDefaultsContext } from "../../tools/defaults/source.ts";
import { isEditableTool, type ToolPreset } from "../../tools/defaults/types.ts";

export class SessionSelection {
	private readonly selection: ToolSelectionController;
	private defaults: ToolDefaults | undefined;
	private get preset() { return this.session.settingsManager.toolPreset(this.workspace.site.platform, !!this.workspace.project); }
	constructor(private session: WorkspaceSession, private workspace: HarnessWorkspace, private ui: ToolDefaultsContext["ui"]) {
		this.selection = new ToolSelectionController(session.loadout, workspace.site.platform);
	}

	async initialize(previous?: string[]) {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		const preset = this.preset;
		this.defaults = await this.workspace.loadDefaults({
			preset, base: [...preset.base, ...active.filter(isMcpToolName)],
			readDefaultTools: () => session.settingsManager.toolEntries,
			ctx: { cwd: session.cwd, isProjectTrusted: () => session.settingsManager.isProjectTrusted(), ui: this.ui },
		});
		this.restore(this.defaults.base, previous);
	}

	navigated() { this.restore(this.session.loadout.getActiveToolNames()); }

	private restore(base: string[], previous?: string[]) {
		if (!this.defaults) throw new Error("工具选择尚未初始化。");
		const { loadout, sessionManager, mcp } = this.session;
		const active = loadout.getActiveToolNames();
		const selected = previous ?? branchToolSelection(sessionManager.getBranch(), active, base, this.defaults.entries);
		const direct = mcp.tools?.list(active).filter(t => t.enabled && t.exposure === "direct").map(t => t.name) ?? [];
		this.selection.refresh([...selected, ...direct], this.defaults);
		loadout.rememberMissingMcp(selected);
	}

	set(name: string, enabled: boolean) {
		if (!this.session.mcp.tools?.set(name, enabled)) this.selection.set(name, enabled);
	}

	setPreset(preset: ToolPreset) {
		const active = this.session.loadout.getActiveToolNames();
		const mcpNames = new Set(this.session.mcp.tools?.list(active).map(tool => tool.name));
		const { base } = this.preset;
		this.selection.setMatching(tool => !mcpNames.has(tool.name), tool => presetIncludes(base, preset, tool));
	}

	persist() { return this.selection.persistDefaults(); }

	snapshot() {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		const all = this.selection.listTools(active);
		const editable = all.filter(isEditableTool);
		const mcpTools = this.session.mcp.tools?.list(active) ?? [];
		const mcpNames = new Set(mcpTools.map(tool => tool.name));
		const ordinary = all.filter(tool => !mcpNames.has(tool.name));
		const callable = new Set(session.loadout.getCallableToolNames());
		const descriptions = new Map(session.state.tools.map(tool => [tool.name, tool.description]));
		return {
			tools: [...ordinary, ...mcpTools].map(tool => ({ ...tool, description: descriptions.get(tool.name) ?? tool.description, callable: callable.has(tool.name) })),
			modelTools: active.filter(name => !session.loadout.isHidden(name)),
			toolDefaultsChanged: this.selection.defaultChanges(editable, session.settingsManager.userToolEntries),
			toolPreset: matchingToolPreset(this.preset.base, editable.filter(tool => !mcpNames.has(tool.name))),
		};
	}
}
