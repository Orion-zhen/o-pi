import type { DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";

export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";

export interface ToolMetadata {
	promptGuidelines?: string[];
	annotations?: import("../mcp/catalog/definition.ts").McpDefinition["annotations"];
	exposure?: ToolExposure;
}

export interface ToolInfo extends ToolMetadata {
	name: string;
	unavailable?: boolean;
	/** MCP 参数名不符合模型接口限制，仍可在脚本中调用。 */
	scriptOnly?: true;
	description: string;
	parameters: object;
	outputSchema?: object;
	exposure: ToolExposure;
	namespace?: DiscoveryNamespace;
}

export interface ToolSelection {
	getAllTools(): ToolInfo[];
	getActiveToolNames(): string[];
	setActiveToolsByName(names: string[]): void;
}
