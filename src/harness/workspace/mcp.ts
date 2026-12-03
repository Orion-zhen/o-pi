import type { ExtensionContext, LoadedMcpConfig, McpExtensionOptions, McpServerConfig } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
import { loadMcpConfig } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";

export interface WorkspaceMcp extends Omit<McpExtensionOptions, "loadConfig"> {
	loadConfig(ctx: ExtensionContext): LoadedMcpConfig | Promise<LoadedMcpConfig>;
}

export function sessionMcpConfig(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">, projectTrusted = ctx.isProjectTrusted()) {
	return loadMcpConfig({ agentDir: getAgentDir(), cwd: ctx.cwd, projectTrusted });
}

/** 两端只交换发现和展示所需的字段。连接参数留在定义服务的一端。 */
export function mcpPresentation({ enabled, description, exposure, toolExposure, timeout, protocol }: McpServerConfig) {
	return { ...(protocol && { protocol }), ...(enabled !== undefined && { enabled }), ...(description !== undefined && { description }), ...(exposure && { exposure }), ...(toolExposure && { toolExposure }), ...(timeout !== undefined && { timeout }) };
}
export type McpCatalog = Pick<LoadedMcpConfig, "autoEnableCodemode" | "errors"> & {
	servers: Array<{ name: string; transport: "http" | "stdio"; presentation: ReturnType<typeof mcpPresentation> }>;
};
