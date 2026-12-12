import type { DirectoryTool, ToolExposure } from "./directory.ts";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";

type Tool = Pick<DirectoryTool, "name" | "exposure" | "parameters">;

export function isIndirectExposure(exposure: ToolExposure | undefined): boolean {
	return exposure === "codemode" || exposure === "deferred";
}

// 工具目录已将不能声明的直接 MCP 工具转为间接暴露。
export function canDeclareTool(tool: { exposure?: ToolExposure; parameters: object }): boolean {
	return !isIndirectExposure(tool.exposure) || isMcpInputSchemaDeclarable(tool.parameters);
}

export function isSearchableTool(tool: Tool): boolean {
	return isIndirectExposure(tool.exposure) && isMcpInputSchemaDeclarable(tool.parameters);
}

export function needsToolSearch(tools: readonly Tool[], active: ReadonlySet<string>, pending: boolean): boolean {
	if (active.has("codemode")) return false;
	return pending || tools.some((tool) => !active.has(tool.name) && isSearchableTool(tool));
}
