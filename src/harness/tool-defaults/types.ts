import type { ToolInfo } from "@earendil-works/pi-coding-agent";

export type ToolSelectionItem = Pick<ToolInfo, "name" | "description" | "exposure"> & (
	| { available: true; enabled: boolean }
	| { available: false; enabled: false }
);

export const TOOL_PRESETS = ["vanilla", "web-chat", "offline", "no-tools"] as const;
export type ToolPreset = typeof TOOL_PRESETS[number];
