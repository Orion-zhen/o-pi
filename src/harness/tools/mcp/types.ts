import type { McpHttpServerConfig, McpStdioServerConfig, Root } from "@earendil-works/pi-mcp";

export const MCP_EXPOSURES = ["codemode", "deferred", "direct", "hidden"] as const;
export type McpExposure = typeof MCP_EXPOSURES[number];

export function resolveExposureAlias(value: unknown): unknown {
	return value === "codemode-deferred" ? "codemode" : value;
}

export function isMcpExposure(value: unknown): value is McpExposure {
	return MCP_EXPOSURES.some(option => option === value);
}

export type McpServerSettings = Pick<McpStdioServerConfig | McpHttpServerConfig, "enabled" | "description" | "protocol" | "timeout"> & {
	exposure?: McpExposure;
	toolExposure?: Record<string, McpExposure>;
};

export type ValidatedMcpServer =
	| { kind: "stdio"; config: McpStdioServerConfig & McpServerSettings }
	| { kind: "http"; config: McpHttpServerConfig & McpServerSettings & { auth?: { provider: string } } };

export type LocalMcpServerEntry = ValidatedMcpServer & { name: string; scope: "global" | "project" };
export type McpServerEntry = LocalMcpServerEntry | {
	kind: "remote";
	root: Root;
	transport: ValidatedMcpServer["kind"];
	name: string;
	scope: "project";
	config: McpServerSettings;
};

export interface LoadedMcpConfig {
	servers: McpServerEntry[];
	errors: string[];
}

export const DEFAULT_MCP_TIMEOUT_SECONDS = 60;
export const LIST_MCP_RESOURCES_TOOL = "list_mcp_resources";
export const LIST_MCP_RESOURCE_TEMPLATES_TOOL = "list_mcp_resource_templates";
export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";
