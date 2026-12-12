import type { DirectoryTool, ToolExposure } from "./directory.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";

export const pendingMcpNamespaces = new WeakMap<Pick<SessionManager, "getSessionId">, ReadonlyMap<string, string>>();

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

export function needsToolSearch(tools: readonly Tool[], active: ReadonlySet<string>, session: Pick<SessionManager, "getSessionId"> | undefined): boolean {
	if (active.has("codemode")) return false;
	if (session && pendingMcpNamespaces.get(session)?.size) return true;
	return tools.some((tool) => !active.has(tool.name) && isSearchableTool(tool));
}
