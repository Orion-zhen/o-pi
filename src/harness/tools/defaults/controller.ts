import type { ToolSelection } from "../discovery/directory.ts";
import { workspaceShells } from "../shell/runtime/platform.ts";
import { canDeclareTool } from "../discovery/search.ts";
import { toolEntries } from "./settings.ts";
import { resolveToolDefaults } from "./selection.ts";
import { userDefaultBase, type ToolDefaults, type ToolDefinitionLookup } from "./source.ts";
import { isEditableTool, type ToolSelectionItem } from "./types.ts";

function allowedSelection(names: readonly string[], editable: readonly ToolSelectionItem[]): Set<string> {
	const allowed = new Set(editable.map(tool => tool.name));
	allowed.add("tool_search");
	return new Set(names.filter(name => allowed.has(name)));
}

export class ToolSelectionController {
	private defaults: ToolDefaults | undefined;

	constructor(private readonly tools: ToolSelection & { isHidden(name: string): boolean }, private readonly platform: NodeJS.Platform) {}

	/** 开关控制声明集合，不表示权限。脚本专用和延迟工具仍可嵌套调用。 */
	listTools(activeTools: readonly string[]): ToolSelectionItem[] {
		const active = new Set(activeTools);
		const searchAvailable = active.has("tool_search") && !this.tools.isHidden("tool_search");
		return this.tools.getAllTools().filter(tool => tool.exposure !== "hidden").map((tool): ToolSelectionItem => {
			const { name, description, exposure } = tool;
			const available = name === "tool_search" ? searchAvailable
				: name === "powershell" ? workspaceShells(this.platform).includes("powershell") : canDeclareTool(tool);
			return available ? { name, description, exposure, available: true, enabled: active.has(name) }
				: { name, description, exposure, available: false, enabled: false };
		});
	}

	refresh(initialTools: readonly string[], defaults: ToolDefaults): void {
		this.defaults = defaults;
		const current = this.tools.getActiveToolNames();
		const editable = this.editableTools(current);
		// 即使名称相同，切换分支也可能改变待发现服务和隐藏声明。
		this.tools.setActiveToolsByName([...allowedSelection(initialTools, editable)]);
	}

	set(name: string, enabled: boolean): void {
		this.setMatching(tool => tool.name === name, () => enabled);
	}

	setMatching(matches: (tool: ToolSelectionItem) => boolean, enabled: (tool: ToolSelectionItem) => boolean): void {
		const current = this.tools.getActiveToolNames();
		const editable = this.editableTools(current);
		const targets = editable.filter(matches);
		if (!targets.length) return;
		const next = allowedSelection(current, editable);
		for (const tool of targets) {
			if (enabled(tool)) next.add(tool.name); else next.delete(tool.name);
		}
		this.commit(current, next);
	}

	defaultChanges(editable: readonly ToolSelectionItem[], definition: ToolDefinitionLookup, userDefaults: string[] | undefined): boolean | null {
		if (!this.defaults?.save) return null;
		if (this.defaults.scope === "project") {
			const expected = new Set(resolveToolDefaults(this.defaults.base, this.defaults.entries));
			return editable.some(tool => tool.enabled !== expected.has(tool.name));
		}
		const expected = new Set(resolveToolDefaults(userDefaultBase(definition, editable), toolEntries(userDefaults)));
		expected.delete("tool_search");
		const current = editable.filter(tool => tool.enabled);
		return current.length !== expected.size || current.some(tool => !expected.has(tool.name));
	}

	async persistDefaults(): Promise<string> {
		if (!this.defaults?.save) throw new Error("Tool defaults are unavailable.");
		const selected = this.editableTools(this.tools.getActiveToolNames()).filter(tool => tool.enabled);
		return this.defaults.save(selected.map(tool => tool.name));
	}

	private editableTools(active: string[]): ToolSelectionItem[] {
		return this.listTools(active).filter(isEditableTool);
	}

	private commit(current: readonly string[], next: Set<string>): void {
		if (next.size !== current.length || current.some(name => !next.has(name))) this.tools.setActiveToolsByName([...next]);
	}
}
