import type { ToolDefinitionLookup } from "./source.ts";
import { TOOL_PRESETS, type ToolPreset, type ToolSelectionItem } from "./types.ts";

const webTools = new Set(["websearch", "webfetch"]);

export function presetIncludes(definition: ToolDefinitionLookup, preset: ToolPreset, tool: ToolSelectionItem): boolean {
	switch (preset) {
		case "no-tools": return false;
		case "web-chat": return webTools.has(tool.name);
		case "offline":
		case "vanilla":
			return (preset !== "offline" || !webTools.has(tool.name)) && (tool.exposure === "direct" || tool.exposure === "model-only")
				&& definition(tool.name)?.defaultActive !== false;
	}
}

export function matchingToolPreset(definition: ToolDefinitionLookup, editableBuiltin: readonly ToolSelectionItem[]): ToolPreset | null {
	return TOOL_PRESETS.find(preset => editableBuiltin.every(tool => tool.enabled === presetIncludes(definition, preset, tool))) ?? null;
}
