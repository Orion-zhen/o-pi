import type { DirectoryTool } from "../tool-loadout/directory.ts";

export type ToolSelectionItem = Pick<DirectoryTool, "name" | "description" | "exposure"> & (
	| { available: true; enabled: boolean }
	| { available: false; enabled: false }
);

export function isEditableTool(tool: ToolSelectionItem): boolean {
	return tool.available && tool.name !== "tool_search";
}

export interface ToolSelectorOptions {
	tools: ToolSelectionItem[];
	onChange(toolName: string, enabled: boolean): ToolSelectionItem[];
	onPersist?(): Promise<boolean>;
}

export const TOOL_PRESETS = ["vanilla", "web-chat", "offline", "no-tools"] as const;
export type ToolPreset = typeof TOOL_PRESETS[number];
