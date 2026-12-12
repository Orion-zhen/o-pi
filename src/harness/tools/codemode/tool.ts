import type { AgentToolCallOutcome, AgentState } from "@earendil-works/pi-agent-core";
import type { CodemodeCallStatus, CodemodeJsonSchema, CodemodeStoreWrites } from "@earendil-works/pi-codemode";
import type { DiscoveryTool } from "@earendil-works/pi-codemode/discovery";
import type { Models } from "@earendil-works/pi-ai";
import type { SessionManager } from "../../session/history/manager.ts";
import type { ToolSelection } from "../discovery/directory.ts";

export const CODEMODE_DOCS_PATH = "opi://docs/reference/codemode/scripts.md";
export type ScriptTool = AgentState["tools"][number];
export type CodemodeToolInput = { code: string };
export const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";

export type CodemodeModelRuntime = Pick<
	Models,
	"getModelsOfType" | "getAvailableOfType" | "getModelOfType" | "classify" | "generateImages"
>;

const TEXT_OUTPUT_SCHEMA: CodemodeJsonSchema = { type: "string" };

export interface CodemodeNestedCall {
	id: string;
	name: string;
	args: string;
	status: "running" | CodemodeCallStatus;
	durationMs?: number;
	error?: string;
	cost?: number;
}

export interface CodemodeToolDetails {
	calls: CodemodeNestedCall[];
	fullOutputPath?: string;
}

export function toCodemodeDeclaration(
	tool: Pick<ScriptTool, "name" | "description" | "parameters" | "outputSchema">,
	guidelines: readonly string[] = [],
): DiscoveryTool {
	const bullets = guidelines.flatMap((guideline) => (guideline.trim() ? [`- ${guideline.trim()}`] : []));
	return {
		name: tool.name,
		description: bullets.length > 0 ? `${tool.description.trim()}\n\n${bullets.join("\n")}` : tool.description,
		inputSchema: tool.parameters as CodemodeJsonSchema,
		outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? TEXT_OUTPUT_SCHEMA,
	};
}

export interface ScriptContext extends Pick<ToolSelection, "getToolDefinition"> {
	config: import("../../session/settings/types.ts").ToolPreferences["codemode"];
	appendEntry(customType: string, data: CodemodeStoreWrites): void;
	tools: readonly ScriptTool[];
	sessionManager: Pick<SessionManager, "getBranch" | "getSessionId">;
	modelRegistry: CodemodeModelRuntime;
	executeTool(name: string, args: unknown, signal: AbortSignal): Promise<AgentToolCallOutcome>;
}
