import type { ToolInfo } from "@earendil-works/pi-coding-agent";

export type ToolSelectionItem = Pick<ToolInfo, "name" | "description" | "exposure"> & (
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
