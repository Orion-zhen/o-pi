import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SystemMessage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "../history/types.ts";
import type { SessionHost } from "../options.ts";
import { isMcpToolName } from "../../tools/mcp/workspace.ts";
import { matchingToolPreset, presetIncludes } from "../../tools/defaults/presets.ts";
import { resolveToolDefaults } from "../../tools/defaults/entries.ts";
import type { ToolDefaults } from "../../tools/defaults/source.ts";
import { isEditableTool, type ToolPreset, type ToolSelectionItem } from "../../tools/defaults/types.ts";
import type { WorkspaceSession } from "../workspace-session.ts";
import type { HarnessWorkspace } from "../workspace.ts";

function branchToolSelection(branch: readonly SessionEntry[]) {
	let systems: SystemMessage[] = [];
	for (const entry of branch) {
		if (entry.type === "compaction" && entry.systemMessage) systems = [entry.systemMessage];
		else if (entry.type === "message" && entry.message.role === "system") systems.push(entry.message);
	}
	if (!systems.length) return;
	return [...getCurrentTools(systems).map(tool => tool.name), "tool_search"];
}

export class SessionSelection {
	private defaults: ToolDefaults | undefined;
	private restored = new Set<string>();
	private pendingMcp = new Set<string>();

	constructor(private session: WorkspaceSession, private workspace: HarnessWorkspace, private host: SessionHost) {}

	get assigned() { return this.host.kind === "subagent" ? this.host.tools : undefined; }

	private get baseTools() {
		return this.session.settingsManager.tools.defaults.default_tools;
	}

	namesForReload() { return [...this.session.loadout.getActiveToolNames(), ...this.pendingMcp]; }

	async initialize(previous?: string[]) {
		if (this.host.kind === "subagent") return this.session.loadout.restore(this.host.tools);
		const { settingsManager, sessionManager } = this.session;
		this.defaults = await this.workspace.loadDefaults({
			settings: settingsManager.tools, trusted: settingsManager.isProjectTrusted(), ui: this.host.ui,
		});
		if (previous) return this.restoreNames(previous);
		const defaults = this.defaultNames(this.baseTools);
		// 首次声明沿用本地配置或远端随包预设的顺序，分支决定启用哪些工具。
		const order = this.defaults.scope === "user" ? defaults : this.baseTools;
		this.restoreNames(branchToolSelection(sessionManager.getBranch()) ?? defaults, order);
	}

	restore(branch: readonly SessionEntry[]) {
		this.session.mcp.restore(branch);
		this.restoreNames(branchToolSelection(branch) ?? this.defaultNames(this.session.loadout.getActiveToolNames()));
	}

	private defaultNames(base: string[]) {
		return resolveToolDefaults(base, this.defaults?.entries).filter(name => !isMcpToolName(name));
	}

	private restoreNames(names: string[], order?: string[]) {
		this.restored = new Set(names);
		this.pendingMcp = new Set(names.filter(name => isMcpToolName(name) && !this.session.mcp.catalog.has(name)));
		this.session.loadout.restore([...names, ...this.directMcp()], order);
	}

	private *directMcp() {
		for (const tool of this.session.mcp.catalog.values()) if (tool.exposure === "direct") yield tool.name;
	}

	refreshMcp() {
		const { loadout, mcp } = this.session;
		// 子代理只补入委派时指定的工具，不自动启用其他直接工具。
		const next = [...loadout.getActiveToolNames(), ...(this.assigned ?? this.directMcp())];
		for (const name of this.pendingMcp) {
			if (!mcp.catalog.has(name)) continue;
			next.push(name);
			this.pendingMcp.delete(name);
		}
		loadout.setActiveToolsByName(next);
	}

	private listTools() {
		const { loadout, tools } = this.session;
		const active = loadout.getActiveToolNames();
		const activeSet = new Set(active);
		const ordinary = tools.builtinTools.map((tool): ToolSelectionItem => {
			const { name, description, exposure } = tool;
			const available = name === "tool_search" ? activeSet.has(name) && !loadout.isHidden(name) : !tool.unavailable;
			return { name, description, exposure, ...(available ? { available, enabled: activeSet.has(name) } : { available, enabled: false }) };
		});
		return { active, activeSet, ordinary, editable: ordinary.filter(isEditableTool) };
	}

	set(name: string, enabled: boolean) {
		if (this.session.mcp.current?.selection.set(name, enabled)) return;
		this.setBuiltinTools(tool => tool.name === name ? enabled : tool.enabled);
	}

	setPreset(preset: ToolPreset) {
		const base = this.baseTools;
		this.setBuiltinTools(tool => presetIncludes(base, preset, tool));
	}

	private setBuiltinTools(select: (tool: ToolSelectionItem) => boolean) {
		const { activeSet, editable } = this.listTools();
		let changed = false;
		for (const tool of editable) {
			const enabled = select(tool);
			if (enabled === tool.enabled) continue;
			changed = true;
			if (enabled) activeSet.add(tool.name);
			else {
				activeSet.delete(tool.name);
				// 追加工具保留待恢复项，移除原选择则放弃尚未到达的工具。
				if (this.restored.has(tool.name)) this.pendingMcp.clear();
			}
		}
		if (changed) this.session.loadout.setActiveToolsByName([...activeSet]);
	}

	private defaultChanges(editable: ToolSelectionItem[]) {
		const { defaults } = this;
		if (!defaults?.save) return null;
		const entries = defaults.scope === "project" ? defaults.entries : this.session.settingsManager.tools.user.default_tools;
		const expected = new Set((entries ?? this.baseTools).filter(name => !isMcpToolName(name)));
		if (defaults.scope === "project" || !entries) return editable.some(tool => tool.enabled !== expected.has(tool.name));
		expected.delete("tool_search");
		const current = editable.filter(tool => tool.enabled);
		return current.length !== expected.size || current.some(tool => !expected.has(tool.name));
	}

	async persist() {
		const { defaults } = this;
		if (!defaults?.save) throw new Error("Tool defaults are unavailable.");
		const { editable } = this.listTools();
		await defaults.save(editable.filter(tool => tool.enabled).map(tool => tool.name));
	}

	snapshot() {
		const { session } = this;
		const { active, activeSet, ordinary, editable } = this.listTools();
		const mcpTools = session.mcp.current?.selection.list(activeSet) ?? [];
		const callable = new Set(session.loadout.callable(activeSet).map(tool => tool.name));
		return {
			tools: [...ordinary, ...mcpTools].map(tool => ({ ...tool, callable: callable.has(tool.name) })),
			modelTools: active.filter(name => !session.loadout.isHidden(name)),
			toolDefaultsChanged: this.defaultChanges(editable),
			toolPreset: matchingToolPreset(this.baseTools, editable),
		};
	}
}
