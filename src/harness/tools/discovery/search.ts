import type { ToolInfo, ToolExposure } from "./directory.ts";

export function isIndirectExposure(exposure: ToolExposure): boolean {
	return exposure === "codemode" || exposure === "deferred";
}

export function isSearchableTool(tool: ToolInfo): boolean {
	return isIndirectExposure(tool.exposure) && !tool.scriptOnly;
}
