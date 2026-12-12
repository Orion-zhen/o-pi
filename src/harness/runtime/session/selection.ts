import type { WorkspaceSession } from "./workspace-session.ts";
import type { HarnessWorkspace } from "../../bindings/session.ts";
import { ToolSelectionController } from "../../tool-defaults/controller.ts";
import { matchingToolPreset, presetIncludes } from "../../tool-defaults/presets.ts";
import { minimatch } from "minimatch";
import { applyToolModifiers, branchToolSelection, isToolModifier } from "../../tool-defaults/selection.ts";
import type { ToolDefaults, ToolDefaultsContext } from "../../tool-defaults/source.ts";
import { isEditableTool, type ToolPreset } from "../../tool-defaults/types.ts";

export class SessionSelection {
	private readonly selection: ToolSelectionController;
	private defaults: ToolDefaults | undefined;
	private definition = (name: string) => this.session.loadout.getToolDefinition(name);
	constructor(private session: WorkspaceSession, private workspace: HarnessWorkspace, private ui: ToolDefaultsContext["ui"], readonly startup?: import("../args.ts").Args) {
		this.selection = new ToolSelectionController({ getAllTools: () => session.loadout.getAllTools(), getActiveTools: () => session.loadout.getActiveToolNames(),
			setActiveTools: names => session.loadout.setActiveToolsByName(names) }, workspace.site.platform);
	}

	async initialize(previous?: string[]) {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		this.defaults = await this.workspace.loadDefaults({ readDefaultTools: () => session.settingsManager.getSettings().defaultTools,
			ctx: { cwd: session.cwd, isProjectTrusted: () => session.settingsManager.isProjectTrusted(), ui: this.ui }, active });
		this.restore(this.defaults.base, previous);
	}

	navigated() { this.restore(this.session.loadout.getActiveToolNames()); }

	// MCP 发现可晚于默认工具初始化，两条路径必须遵循同一组命令行约束。
	allowDirect(name: string) {
		const { tools = [], noTools, excludeTools = [] } = this.startup ?? {};
		if (excludeTools.some(pattern => minimatch(name, pattern))) return false;
		if (tools.some(entry => !isToolModifier(entry))) return tools.some(pattern => minimatch(name, pattern));
		return tools.includes("+" + name) || (!noTools && !tools.includes("-" + name));
	}

	private restore(base: string[], previous?: string[]) {
		if (!this.defaults) throw new Error("工具选择尚未初始化。");
		const { loadout, sessionManager, mcp } = this.session;
		const active = loadout.getActiveToolNames();
		const { tools = [], noTools, noBuiltinTools } = this.startup ?? {};
		const names = tools.some(name => !isToolModifier(name))
			? loadout.getAllTools().map(t => t.name)
			: noTools || noBuiltinTools ? applyToolModifiers([], tools)
			: branchToolSelection(sessionManager.getBranch(), active, base, this.defaults.entries, tools);
		const selected = previous ?? names.filter(name => this.allowDirect(name));
		const direct = mcp.tools?.list(active).filter(t => t.enabled && t.exposure === "direct" && this.allowDirect(t.name)).map(t => t.name) ?? [];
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
