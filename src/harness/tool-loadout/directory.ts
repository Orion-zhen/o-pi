import type { AgentTool } from "@earendil-works/pi-agent-core";

export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";
export interface ToolNamespace {
	name: string;
	aliases?: readonly string[];
	description?: string;
	instructions?: string;
}
export interface DirectoryTool {
	name: string;
	description: string;
	parameters: object;
	exposure: ToolExposure;
	namespace?: ToolNamespace;
	reachesTools?(args: Record<string, unknown>): "all" | readonly string[];
}
export interface ToolSelection {
	getAllTools(): DirectoryTool[];
	getActiveTools(): string[];
	setActiveTools(names: string[]): void;
}
export interface DiscoveryLoadout {
	registered: readonly AgentTool[];
	declared: readonly AgentTool[];
	getExposure(name: string): ToolExposure;
}

export type SourceInfo = import("../project-resources/catalog.ts").SourceInfo;
export interface ToolMetadata {
	label: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	outputSchema?: object;
	defaultActive?: boolean;
	exposure?: ToolExposure;
	annotations?: import("../workspace/mcp/definition.ts").McpDefinition["annotations"];
}
export type ToolDefinition = Omit<DirectoryTool, "exposure"> & ToolMetadata;
export type ToolInfo = DirectoryTool & Pick<ToolMetadata, "outputSchema" | "promptGuidelines" | "annotations"> & { sourceInfo: SourceInfo };
