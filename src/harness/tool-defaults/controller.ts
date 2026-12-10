import type { AgentSession, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { workspaceShells } from "../shell-tools/runtime/platform.ts";
import { canDeclareTool, needsToolSearch } from "../tool-loadout/search.ts";
import { toolEntries } from "./settings.ts";
import { resolveToolDefaults, userDefaultBase, type ToolDefaults } from "./source.ts";
import { isEditableTool, type ToolSelectionItem } from "./types.ts";

function allowedSelection(names: readonly string[], editable: readonly ToolSelectionItem[]): Set<string> {
	const allowed = new Set(editable.map(tool => tool.name));
	allowed.add("tool_search");
	return new Set(names.filter(name => allowed.has(name)));
}

export class ToolSelectionController {
	private defaults: ToolDefaults | undefined;
	private subagentAvailable = false;
	private session: ExtensionContext["sessionManager"] | undefined;

	constructor(private readonly pi: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "setActiveTools">, private readonly platform: NodeJS.Platform) {}

	get canPersistDefaults(): boolean {
		return this.defaults?.save !== undefined;
	}

	/** 开关控制声明集合，不表示权限。脚本专用和延迟工具仍可嵌套调用。 */
	listTools(tools = this.pi.getAllTools(), activeTools = this.pi.getActiveTools()): ToolSelectionItem[] {
		const active = new Set(activeTools);
		const searchAvailable = active.has("tool_search") && needsToolSearch(tools, active, this.session);
		return tools.filter(tool => tool.exposure !== "hidden").map((tool): ToolSelectionItem => {
			const { name, description, exposure } = tool;
			const available = name === "tool_search" ? searchAvailable
				: name === "subagent" ? this.subagentAvailable
				: name === "powershell" ? workspaceShells(this.platform).includes("powershell") : canDeclareTool(tool);
			return available ? { name, description, exposure, available: true, enabled: active.has(name) }
				: { name, description, exposure, available: false, enabled: false };
		});
	}

	refresh(subagentAvailable: boolean, initialTools: readonly string[], session: ExtensionContext["sessionManager"], defaults: ToolDefaults): void {
		this.defaults = defaults;
		this.session = session;
		this.subagentAvailable = subagentAvailable;
		const current = this.pi.getActiveTools();
		const editable = this.editableTools(current);
		this.commit(current, allowedSelection(initialTools, editable));
	}

	set(name: string, enabled: boolean): void {
		this.setMatching(tool => tool.name === name, () => enabled);
	}

	setMatching(matches: (tool: ToolSelectionItem) => boolean, enabled: (tool: ToolSelectionItem) => boolean): void {
		const current = this.pi.getActiveTools();
		const editable = this.editableTools(current);
		const targets = editable.filter(matches);
		if (!targets.length) return;
		const next = allowedSelection(current, editable);
		for (const tool of targets) {
			if (enabled(tool)) next.add(tool.name); else next.delete(tool.name);
		}
		this.commit(current, next);
	}

	defaultChanges(editable: readonly ToolSelectionItem[], session: AgentSession, userDefaults: string[] | undefined): boolean | null {
		if (!this.defaults?.save) return null;
		if (this.defaults.scope === "project") {
			const expected = new Set(resolveToolDefaults(this.defaults.base, this.defaults.entries));
			return editable.some(tool => tool.enabled !== expected.has(tool.name));
		}
		const expected = new Set(resolveToolDefaults(userDefaultBase(session, editable), toolEntries(userDefaults)));
		expected.delete("tool_search");
		const current = editable.filter(tool => tool.enabled);
		return current.length !== expected.size || current.some(tool => !expected.has(tool.name));
	}

	async persistDefaults(): Promise<string> {
		if (!this.defaults?.save) throw new Error("Tool defaults are unavailable.");
		const selected = this.editableTools(this.pi.getActiveTools()).filter(tool => tool.enabled);
		return this.defaults.save(selected.map(tool => tool.name));
	}

	private editableTools(active: string[]): ToolSelectionItem[] {
		return this.listTools(this.pi.getAllTools(), active).filter(isEditableTool);
	}

	private commit(current: readonly string[], next: Set<string>): void {
		if (next.size !== current.length || current.some(name => !next.has(name))) this.pi.setActiveTools([...next]);
	}
}
