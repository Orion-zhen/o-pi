import { LIST_MCP_RESOURCES_TOOL, LIST_MCP_RESOURCE_TEMPLATES_TOOL, READ_MCP_RESOURCE_TOOL, type LoadedMcpConfig, type McpServerSettings, type ValidatedMcpServer } from "./types.ts";
import type { McpTransportFactory } from "./client/connection.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { loadMcpConfig } from "./config.ts";

export interface WorkspaceMcp {
	createTransport?: McpTransportFactory;
	loadConfig(ctx: { cwd: string; isProjectTrusted(): boolean }): LoadedMcpConfig | Promise<LoadedMcpConfig>;
}

export function sessionMcpConfig(ctx: { cwd: string; isProjectTrusted(): boolean }, projectTrusted = ctx.isProjectTrusted()) {
	return loadMcpConfig({ agentDir: getAgentDir(), cwd: ctx.cwd, projectTrusted });
}

/** 两端只交换发现和展示所需的字段。连接参数留在定义服务的一端。 */
export function mcpPresentation({ enabled, description, exposure, toolExposure, timeout, protocol }: McpServerSettings): McpServerSettings {
	return { ...(protocol && { protocol }), ...(enabled !== undefined && { enabled }), ...(description !== undefined && { description }), ...(exposure && { exposure }), ...(toolExposure && { toolExposure }), ...(timeout !== undefined && { timeout }) };
}
export interface McpCatalog {
	servers: Array<{ name: string; transport: ValidatedMcpServer["kind"]; presentation: McpServerSettings }>;
	errors: string[];
}

export const mcpResourceTools = new Set<string>([LIST_MCP_RESOURCES_TOOL, LIST_MCP_RESOURCE_TEMPLATES_TOOL, READ_MCP_RESOURCE_TOOL]);
export const isMcpToolName = (name: string) => name.startsWith("mcp__") || mcpResourceTools.has(name);
