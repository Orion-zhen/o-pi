import type { AgentSession, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyToolModifiers, DEFAULT_TOOL_NAMES, isToolModifier } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { workspaceShells } from "../shell-tools/runtime/platform.ts";
import { saveUserToolDefaults } from "./config.ts";
import { toolEntries } from "./settings.ts";
import type { ToolSelectionItem } from "./types.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	base: string[];
	entries: string[] | undefined;
	save?(tools: readonly string[]): Promise<string>;
}

export type LoadToolDefaults = (input: { pi: ExtensionAPI; ctx: ExtensionContext; active: string[]; noExtensions: boolean; readSettings: boolean }) => ToolDefaults | Promise<ToolDefaults>;

export function resolveToolDefaults(active: readonly string[], entries: readonly string[] | undefined, cli: readonly string[] = []): string[] {
	if (entries === undefined) return applyToolModifiers(active, cli);
	const names = entries.filter(name => !isToolModifier(name));
	// 显式列表（包括空列表）替换可选工具，但不关闭自动搜索入口。
	const base = entries.length === 0 || names.length > 0 ? [...active.filter(name => name === "tool_search"), ...names] : active;
	return applyToolModifiers([...new Set(base)], [...entries, ...cli]);
}

function localBase(names: string[]): string[] {
	return workspaceShells(process.platform)[0] === "bash" ? names : names.filter(name => name !== "bash");
}

/** 全局工具的基准来自 SDK 的内置默认值和注册时启用的扩展，不使用当前分支的选择。 */
export function userDefaultBase(session: AgentSession, editable: readonly ToolSelectionItem[]): string[] {
	return localBase(editable.filter(({ name, exposure }) => {
		if (DEFAULT_TOOL_NAMES.includes(name)) return true;
		const extension = session.extensionRunner.getToolDefinition(name);
		return extension !== undefined && extension.defaultActive !== false && (exposure === "direct" || exposure === "model-only");
	}).map(tool => tool.name));
}

export const userToolDefaults: LoadToolDefaults = ({ pi, active }) => ({
	scope: "user", base: localBase(active),
	get entries() { return toolEntries(pi.getSettings().defaultTools); }, save: saveUserToolDefaults,
});
