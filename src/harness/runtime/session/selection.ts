import type { WorkspaceSession } from "./workspace-session.ts";
import type { HarnessWorkspace } from "../../extensions/session.ts";
import { ToolSelectionController } from "../../tool-defaults/controller.ts";
import { matchingToolPreset, presetIncludes } from "../../tool-defaults/presets.ts";
import { branchToolSelection } from "../../tool-defaults/selection.ts";
import type { ToolDefaults, ToolDefaultsContext } from "../../tool-defaults/source.ts";
import { isEditableTool, type ToolPreset } from "../../tool-defaults/types.ts";

export class SessionSelection {
	private readonly selection: ToolSelectionController;
	private defaults: ToolDefaults | undefined;
	private definition = (name: string) => this.session.loadout.getToolDefinition(name);
	constructor(private session: WorkspaceSession, private workspace: HarnessWorkspace, private ui: ToolDefaultsContext["ui"]) {
		this.selection = new ToolSelectionController({ getAllTools: () => session.loadout.getAllTools(), getActiveTools: () => session.loadout.getActiveToolNames(),
			setActiveTools: names => session.loadout.setActiveToolsByName(names) }, workspace.site.platform);
	}

	async initialize(previous?: string[]) {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		this.defaults = await this.workspace.loadDefaults({ readDefaultTools: () => session.settingsManager.getSettings().defaultTools,
			ctx: { cwd: session.cwd, isProjectTrusted: () => session.settingsManager.isProjectTrusted(), ui: this.ui }, active, readSettings: true, noExtensions: false });
		this.restore(this.defaults.base, previous);
	}

	navigated() { this.restore(this.session.loadout.getActiveToolNames()); }

	private restore(base: string[], previous?: string[]) {
		if (!this.defaults) throw new Error("工具选择尚未初始化。");
		const { loadout, sessionManager, mcp } = this.session;
		const active = loadout.getActiveToolNames();
		const selected = previous ?? branchToolSelection(sessionManager.getBranch(), active, base, this.defaults.entries);
		// 直接工具由服务配置发布。无论发现发生在读取默认值之前还是之后，选择都相同。
		const direct = mcp.tools?.list(active).filter(t => t.enabled && t.exposure === "direct").map(t => t.name) ?? [];
		this.selection.refresh([...selected, ...direct], sessionManager, this.defaults);
		loadout.rememberMissingMcp(selected);
	}

	set(name: string, enabled: boolean) {
		if (!this.session.mcp.tools?.set(name, enabled)) this.selection.set(name, enabled);
	}

	setPreset(preset: ToolPreset) {
		const active = this.session.loadout.getActiveToolNames();
		const mcpNames = new Set(this.session.mcp.tools?.list(active).map(tool => tool.name));
		this.selection.setMatching(tool => !mcpNames.has(tool.name), tool => presetIncludes(this.definition, preset, tool));
	}

	persist() { return this.selection.persistDefaults(); }

	snapshot() {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		const all = this.selection.listTools(session.loadout.getAllTools(), active);
		const editable = all.filter(isEditableTool);
		const mcpTools = this.session.mcp.tools?.list(active) ?? [];
		const mcpNames = new Set(mcpTools.map(tool => tool.name));
		const ordinary = all.filter(tool => !mcpNames.has(tool.name));
		const callable = new Set(session.loadout.getCallableToolNames());
		const descriptions = new Map(session.state.tools.map(tool => [tool.name, tool.description]));
		return {
			tools: [...ordinary, ...mcpTools].map(tool => ({ ...tool, description: descriptions.get(tool.name) ?? tool.description, callable: callable.has(tool.name) })),
			modelTools: active.filter(name => !session.loadout.isHidden(name)),
			toolDefaultsChanged: this.selection.defaultChanges(editable, this.definition, session.settingsManager.getGlobalSettings().defaultTools),
			toolPreset: matchingToolPreset(this.definition, editable.filter(tool => !mcpNames.has(tool.name))),
		};
	}
}
