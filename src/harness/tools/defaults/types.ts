import type { ToolInfo } from "../discovery/directory.ts";

export interface ToolPreferences {
	default_tools: string[];
	shell: { windows: "powershell" | "bash"; other: "bash" };
	extensions: string[];
	codemode: { inline_budget: number; max_workers: number; max_output_tokens: number };
}

export type ToolSelectionItem = Pick<ToolInfo, "name" | "description" | "exposure"> & (
	| { available: true; enabled: boolean }
	| { available: false; enabled: false }
);

export function isEditableTool(tool: ToolSelectionItem): boolean {
	return tool.available && tool.name !== "tool_search";
}

export const TOOL_PRESETS = ["vanilla", "web-chat", "offline", "no-tools"] as const;
export type ToolPreset = typeof TOOL_PRESETS[number];
