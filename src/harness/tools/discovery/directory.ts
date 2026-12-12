import type { DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";

export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";
export interface DirectoryTool {
	name: string;
	description: string;
	parameters: object;
	exposure: ToolExposure;
	namespace?: DiscoveryNamespace;
	reachesTools?(args: Record<string, unknown>): "all" | readonly string[];
}
export interface ToolSelection {
	getAllTools(): DirectoryTool[];
	getActiveToolNames(): string[];
	setActiveToolsByName(names: string[]): void;
	getToolDefinition(name: string): ToolDefinition | undefined;
}

export interface ToolMetadata {
	label: string;
	promptGuidelines?: string[];
	outputSchema?: object;
	defaultActive?: boolean;
	exposure?: ToolExposure;
	annotations?: import("../mcp/catalog/definition.ts").McpDefinition["annotations"];
}
export type ToolDefinition = Omit<DirectoryTool, "exposure"> & ToolMetadata;
export type ToolInfo = DirectoryTool & Pick<ToolMetadata, "outputSchema" | "promptGuidelines" | "annotations">;
