import type { McpHttpServerConfig, McpStdioServerConfig } from "@earendil-works/pi-mcp";

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";
export type McpServerConfig = (McpStdioServerConfig | (McpHttpServerConfig & { auth?: { provider: string } | undefined })) & {
	exposure?: McpExposure;
	toolExposure?: Record<string, McpExposure>;
};
export interface McpServerEntry {
	name: string;
	config: McpServerConfig;
	scope: "global" | "project";
}
export interface LoadedMcpConfig {
	servers: McpServerEntry[];
	errors: string[];
}

export const DEFAULT_MCP_TIMEOUT_SECONDS = 60;
export const LIST_MCP_RESOURCES_TOOL = "list_mcp_resources";
export const LIST_MCP_RESOURCE_TEMPLATES_TOOL = "list_mcp_resource_templates";
export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";
