import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "../history/types.ts";
import { isMcpToolName } from "../../tools/mcp/workspace.ts";
import { canDeclareTool } from "../../tools/discovery/search.ts";
import { toolPreset, userToolEntries } from "../../tools/defaults/config.ts";
import { matchingToolPreset, presetIncludes } from "../../tools/defaults/presets.ts";
import { applyToolModifiers, isSearchModifier, resolveToolDefaults } from "../../tools/defaults/entries.ts";
import type { ToolDefaults, ToolDefaultsContext } from "../../tools/defaults/source.ts";
import { isEditableTool, type ToolPreset, type ToolSelectionItem } from "../../tools/defaults/types.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import type { HarnessWorkspace } from "../workspace.ts";

function branchToolSelection(branch: SessionEntry[], active: string[], base: string[], entries: string[] | undefined) {
	let systems: SystemMessage[] = [];
	for (const entry of branch) {
		if (entry.type === "compaction" && entry.systemMessage) systems = [entry.systemMessage];
		else if (entry.type === "message" && entry.message.role === "system") systems.push(entry.message);
	}
	if (!systems.length) return resolveToolDefaults(base, entries);
	const recorded = getCurrentTools(systems).map(tool => tool.name);
	if (active.includes("tool_search") && !recorded.includes("tool_search")) recorded.push("tool_search");
	return applyToolModifiers(recorded, entries?.filter(isSearchModifier) ?? []);
}

function allowedSelection(names: string[], editable: ToolSelectionItem[]) {
	const allowed = new Set(editable.map(tool => tool.name));
	allowed.add("tool_search");
	return new Set(names.filter(name => allowed.has(name)));
}

export class SessionSelection {
	private defaults: ToolDefaults | undefined;

	constructor(private session: WorkspaceSession, private workspace: HarnessWorkspace, private ui: ToolDefaultsContext["ui"]) {}

	private get preset() {
		return toolPreset(this.session.settingsManager.tools, this.workspace.site.platform, !!this.workspace.project);
	}

	async initialize(previous?: string[]) {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		const preset = this.preset;
		this.defaults = await this.workspace.loadDefaults({
			preset, base: [...preset.base, ...active.filter(isMcpToolName)],
			settings: session.settingsManager.tools,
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
		// 即使名称相同，切换分支也可能改变待发现服务和隐藏声明。
		const editable = this.listTools(active).filter(isEditableTool);
		loadout.setActiveToolsByName([...allowedSelection([...selected, ...direct], editable)]);
		loadout.rememberMissingMcp(selected);
	}

	/** 开关控制声明集合，不表示权限。脚本专用和延迟工具仍可嵌套调用。 */
	private listTools(names: string[]): ToolSelectionItem[] {
		const { loadout } = this.session;
		const active = new Set(names);
		const searchAvailable = active.has("tool_search") && !loadout.isHidden("tool_search");
		return loadout.getAllTools().filter(tool => tool.exposure !== "hidden").map((tool): ToolSelectionItem => {
			const { name, description, exposure } = tool;
			const available = name === "tool_search" ? searchAvailable : !tool.unavailable && canDeclareTool(tool);
			return available ? { name, description, exposure, available: true, enabled: active.has(name) }
				: { name, description, exposure, available: false, enabled: false };
		});
	}

	set(name: string, enabled: boolean) {
		if (this.session.mcp.tools?.set(name, enabled)) return;
		this.setMatching(tool => tool.name === name, () => enabled);
	}

	setPreset(preset: ToolPreset) {
		const active = this.session.loadout.getActiveToolNames();
		const mcpNames = new Set(this.session.mcp.tools?.list(active).map(tool => tool.name));
		const { base } = this.preset;
		this.setMatching(tool => !mcpNames.has(tool.name), tool => presetIncludes(base, preset, tool));
	}

	private setMatching(matches: (tool: ToolSelectionItem) => boolean, enabled: (tool: ToolSelectionItem) => boolean) {
		const { loadout } = this.session;
		const current = loadout.getActiveToolNames();
		const editable = this.listTools(current).filter(isEditableTool);
		const targets = editable.filter(matches);
		if (!targets.length) return;
		const next = allowedSelection(current, editable);
		for (const tool of targets) {
			if (enabled(tool)) next.add(tool.name); else next.delete(tool.name);
		}
		if (next.size !== current.length || current.some(name => !next.has(name))) loadout.setActiveToolsByName([...next]);
	}

	private defaultChanges(editable: ToolSelectionItem[]) {
		const { defaults } = this;
		if (!defaults?.save) return null;
		if (defaults.scope === "project") {
			const expected = new Set(resolveToolDefaults(defaults.base, defaults.entries));
			return editable.some(tool => tool.enabled !== expected.has(tool.name));
		}
		const base = defaults.base.filter(name => editable.some(tool => tool.name === name));
		const expected = new Set(resolveToolDefaults(base, userToolEntries(this.session.settingsManager.tools)));
		expected.delete("tool_search");
		const current = editable.filter(tool => tool.enabled);
		return current.length !== expected.size || current.some(tool => !expected.has(tool.name));
	}

	async persist() {
		const { defaults, session } = this;
		if (!defaults?.save) throw new Error("Tool defaults are unavailable.");
		const selected = this.listTools(session.loadout.getActiveToolNames()).filter(tool => isEditableTool(tool) && tool.enabled);
		await defaults.save(selected.map(tool => tool.name));
		if (defaults.scope === "user") session.settingsManager.reload();
	}

	snapshot() {
		const { session } = this;
		const active = session.loadout.getActiveToolNames();
		const all = this.listTools(active);
		const editable = all.filter(isEditableTool);
		const mcpTools = session.mcp.tools?.list(active) ?? [];
		const mcpNames = new Set(mcpTools.map(tool => tool.name));
		const ordinary = all.filter(tool => !mcpNames.has(tool.name));
		const callable = new Set(session.loadout.getCallableToolNames());
		const descriptions = new Map(session.state.tools.map(tool => [tool.name, tool.description]));
		return {
			tools: [...ordinary, ...mcpTools].map(tool => ({ ...tool, description: descriptions.get(tool.name) ?? tool.description, callable: callable.has(tool.name) })),
			modelTools: active.filter(name => !session.loadout.isHidden(name)),
			toolDefaultsChanged: this.defaultChanges(editable),
			toolPreset: matchingToolPreset(this.preset.base, editable.filter(tool => !mcpNames.has(tool.name))),
		};
	}
}
