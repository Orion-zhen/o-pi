import type { ToolInfo, ToolExposure } from "./directory.ts";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";

export function isIndirectExposure(exposure: ToolExposure): boolean {
	return exposure === "codemode" || exposure === "deferred";
}

// 工具目录已将不能声明的直接 MCP 工具转为间接暴露。
export function canDeclareTool(tool: ToolInfo): boolean {
	return !isIndirectExposure(tool.exposure) || isMcpInputSchemaDeclarable(tool.parameters);
}

export function isSearchableTool(tool: ToolInfo): boolean {
	return isIndirectExposure(tool.exposure) && isMcpInputSchemaDeclarable(tool.parameters);
}
