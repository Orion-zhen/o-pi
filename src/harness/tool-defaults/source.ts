import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_TOOL_NAMES } from "./selection.ts";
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

export type ToolDefaultsContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted"> & { ui: Pick<ExtensionContext["ui"], "notify"> };

export type LoadToolDefaults = (input: { readDefaultTools(): unknown; ctx: ToolDefaultsContext; active: string[]; noExtensions: boolean; readSettings: boolean }) => ToolDefaults | Promise<ToolDefaults>;

function localBase(names: string[]): string[] {
	return workspaceShells(process.platform)[0] === "bash" ? names : names.filter(name => name !== "bash");
}

export type ToolDefinitionLookup = (name: string) => { defaultActive?: boolean } | undefined;

/** 默认集合取自内置默认值和注册时启用的工具，不使用当前分支的选择。 */
export function userDefaultBase(definition: ToolDefinitionLookup, editable: readonly ToolSelectionItem[]): string[] {
	return localBase(editable.filter(({ name, exposure }) => {
		if (DEFAULT_TOOL_NAMES.includes(name)) return true;
		const extension = definition(name);
		return extension !== undefined && extension.defaultActive !== false && (exposure === "direct" || exposure === "model-only");
	}).map(tool => tool.name));
}

export const userToolDefaults: LoadToolDefaults = ({ readDefaultTools, active }) => ({
	scope: "user", base: localBase(active),
	get entries() { return toolEntries(readDefaultTools()); }, save: saveUserToolDefaults,
});
