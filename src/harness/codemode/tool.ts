import type { AgentToolCallOutcome, AgentState } from "@earendil-works/pi-agent-core";
import type { CodemodeJsonSchema, CodemodeTool } from "@earendil-works/pi-codemode";
import type { Models } from "@earendil-works/pi-ai";
import type { SessionManager } from "../session/manager.ts";
import type { DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";
import { join } from "node:path";
import { installationRoot } from "../runtime/paths.ts";
export const CODEMODE_DOCS_PATH = join(installationRoot(), "docs/reference/codemode/scripts.md");
export type ScriptTool = AgentState["tools"][number];
export type CodemodeToolInput = { code: string };
export const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";

export interface CodemodeStoreEntryData {
	set: Record<string, unknown>;
	delete: string[];
}

export type CodemodeModelRuntime = Pick<
	Models,
	"getModelsOfType" | "getAvailableOfType" | "getModelOfType" | "classify" | "generateImages"
>;

export interface CodemodeToolOptions {
	getToolNamespace: (toolName: string) => DiscoveryNamespace | undefined;
	getToolGuidelines: () => ReadonlyMap<string, readonly string[]>;
	appendEntry: (customType: string, data: CodemodeStoreEntryData) => void;
}

const TEXT_OUTPUT_SCHEMA: CodemodeJsonSchema = { type: "string" };

export type CodemodeNestedCallStatus = "running" | "ok" | "error" | "cancelled";

export interface CodemodeNestedCall {
	id: string;
	name: string;
	args: string;
	status: CodemodeNestedCallStatus;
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
): Omit<CodemodeTool, "execute"> {
	const bullets = guidelines.flatMap((guideline) => (guideline.trim() ? [`- ${guideline.trim()}`] : []));
	return {
		name: tool.name,
		description: bullets.length > 0 ? `${tool.description.trim()}\n\n${bullets.join("\n")}` : tool.description,
		inputSchema: tool.parameters as CodemodeJsonSchema,
		outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? TEXT_OUTPUT_SCHEMA,
	};
}

export interface ScriptContext {
	tools: readonly ScriptTool[];
	sessionManager: Pick<SessionManager, "getBranch" | "getSessionId">;
	modelRegistry: CodemodeModelRuntime;
	executeTool(name: string, args: unknown, options: { signal: AbortSignal }): Promise<AgentToolCallOutcome>;
}
