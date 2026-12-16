import { TOOL_PRESETS, type ToolPreset, type ToolSelectionItem } from "./types.ts";

const webTools = new Set(["websearch", "webfetch"]);

export function presetIncludes(base: readonly string[], preset: ToolPreset, tool: ToolSelectionItem): boolean {
	switch (preset) {
		case "no-tools": return false;
		case "web-chat": return webTools.has(tool.name);
		case "offline":
		case "vanilla":
			return (preset !== "offline" || !webTools.has(tool.name)) && (tool.exposure === "direct" || tool.exposure === "model-only")
				&& base.includes(tool.name);
	}
}

export function matchingToolPreset(base: readonly string[], editableBuiltin: readonly ToolSelectionItem[]): ToolPreset | null {
	return TOOL_PRESETS.find(preset => editableBuiltin.every(tool => tool.enabled === presetIncludes(base, preset, tool))) ?? null;
}
