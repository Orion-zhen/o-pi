import type { ExtensionAPI, ExtensionContext, ToolInfo } from "@earendil-works/pi-coding-agent";
import { workspaceShells } from "../shell-runtime/platform.ts";
import { saveUserToolDefaults } from "./config.ts";
import { resolveToolDefaults, toolEntries } from "./initial.ts";
import { needsToolSearch } from "../tool-search/loadout.ts";

export type ToolSelectionItem = Pick<ToolInfo, "name" | "description" | "exposure"> & (
	| { available: true; enabled: boolean }
	| { available: false; enabled: false }
);

export class ToolSelectionController {
	private baseline: string[] | undefined;
	private subagentAvailable = false;
	private session: ExtensionContext["sessionManager"] | undefined;

	constructor(private readonly pi: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "setActiveTools">, private readonly sshPlatform?: NodeJS.Platform) {}

	get canPersistUserDefaults(): boolean {
		return this.sshPlatform === undefined;
	}

	/** 开关控制声明集合，不表示权限。脚本专用和延迟工具仍可嵌套调用。 */
	listTools(tools = this.pi.getAllTools(), activeTools = this.pi.getActiveTools()): ToolSelectionItem[] {
		const active = new Set(activeTools);
		const searchAvailable = active.has("tool_search") && needsToolSearch(tools, active, this.session);
		return tools.filter((tool) => tool.exposure !== "hidden").map(({ name, description, exposure }) => {
			const available = name === "tool_search" ? searchAvailable : this.selectable({ name, exposure });
			return { name, description, exposure, ...(available
				? { available: true as const, enabled: active.has(name) }
				: { available: false as const, enabled: false as const }) };
		});
	}

	/** 按当前注册表和本地可用性应用会话选择。 */
	refresh(subagentAvailable: boolean, initialTools: readonly string[], session: ExtensionContext["sessionManager"]): void {
		this.session = session;
		this.subagentAvailable = subagentAvailable;
		this.apply(initialTools);
		this.baseline ??= this.selectedNames();
	}

	set(name: string, enabled: boolean): void {
		this.setMany([{ name, enabled }]);
	}

	setMany(choices: readonly { name: string; enabled: boolean }[]): void {
		const available = this.selectableNames();
		const selectable = choices.filter(({ name }) => available.has(name));
		if (selectable.length === 0) return;
		const names = new Set(this.pi.getActiveTools());
		for (const { name, enabled } of selectable) {
			if (enabled) names.add(name); else names.delete(name);
		}
		this.apply([...names]);
	}

	hasUserDefaultChanges(defaultTools: string[] | undefined): boolean {
		const baseline = this.baseline;
		if (!baseline) return false;
		const defaults = resolveToolDefaults(baseline, toolEntries(defaultTools));
		const expected = new Set(defaults.filter((name) => name !== "tool_search"));
		const current = this.selectedNames();
		return current.length !== expected.size || current.some((name) => !expected.has(name));
	}

	async persistUserDefaults(): Promise<string> {
		if (!this.canPersistUserDefaults) throw new Error("Cannot save user tool defaults from an SSH workspace.");
		return saveUserToolDefaults(this.selectedNames());
	}

	private selectedNames(): string[] {
		const active = new Set(this.pi.getActiveTools());
		return [...this.selectableNames()].filter((name) => active.has(name));
	}

	private selectable(tool: Pick<ToolInfo, "name" | "exposure">): boolean {
		return tool.name !== "tool_search" && tool.exposure !== "hidden"
			&& (tool.name !== "powershell" || workspaceShells(this.sshPlatform ?? process.platform).includes("powershell"))
			&& (tool.name !== "subagent" || this.subagentAvailable);
	}

	private selectableNames(): Set<string> {
		return new Set(this.pi.getAllTools().filter((tool) => this.selectable(tool)).map((tool) => tool.name));
	}

	private apply(names: readonly string[]): void {
		const available = this.selectableNames();
		const next = new Set(names.filter((name) => name === "tool_search" || available.has(name)));
		const current = this.pi.getActiveTools();
		if (next.size !== current.length || current.some((name) => !next.has(name))) this.pi.setActiveTools([...next]);
	}
}
