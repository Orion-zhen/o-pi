import type { ExtensionContext, ToolInfo } from "@earendil-works/pi-coding-agent";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";

export const pendingMcpNamespaces = new WeakMap<ExtensionContext["sessionManager"], ReadonlyMap<string, string>>();

type Tool = Pick<ToolInfo, "name" | "exposure" | "parameters">;

export function isIndirectExposure(exposure: ToolInfo["exposure"] | undefined): boolean {
	return exposure === "codemode" || exposure === "deferred";
}

// SDK 已将不能声明的直接 MCP 工具转为间接暴露。
export function canDeclareTool(tool: { exposure?: ToolInfo["exposure"]; parameters: ToolInfo["parameters"] }): boolean {
	return !isIndirectExposure(tool.exposure) || isMcpInputSchemaDeclarable(tool.parameters);
}

export function isSearchableTool(tool: Tool): boolean {
	return isIndirectExposure(tool.exposure) && isMcpInputSchemaDeclarable(tool.parameters);
}

export function needsToolSearch(tools: readonly Tool[], active: ReadonlySet<string>, session: ExtensionContext["sessionManager"] | undefined): boolean {
	if (active.has("codemode")) return false;
	if (session && pendingMcpNamespaces.get(session)?.size) return true;
	return tools.some((tool) => !active.has(tool.name) && isSearchableTool(tool));
}
