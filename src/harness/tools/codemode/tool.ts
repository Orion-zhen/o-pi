import type { AgentToolCallOutcome } from "@earendil-works/pi-agent-core";
import type { CodemodeCallStatus, CodemodeJsonSchema, CodemodeStoreWrites } from "@earendil-works/pi-codemode";
import type { DiscoveryNamespace, DiscoveryTool } from "@earendil-works/pi-codemode/discovery";
import type { Models } from "@earendil-works/pi-ai";
import type { SessionManager } from "../../session/history/manager.ts";
import type { ToolInfo } from "../discovery/directory.ts";
import type { CallTarget } from "../nested-calls.ts";

export const CODEMODE_DOCS_PATH = "opi://docs/reference/tools/codemode/scripts.md";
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

export function scriptNamespaces(tools: readonly ToolInfo[], pending: readonly DiscoveryNamespace[]) {
	const namespaces = new Map<string, DiscoveryNamespace>();
	for (const tool of tools) if (tool.namespace) namespaces.set(tool.namespace.name, tool.namespace);
	for (const namespace of pending) namespaces.set(namespace.name, namespace);
	return [...namespaces.values()];
}

export function toCodemodeDeclaration(tool: ToolInfo): DiscoveryTool {
	const guidelines = tool.promptGuidelines;
	return {
		name: tool.name,
		...(tool.namespace && { namespace: tool.namespace.name }),
		description: guidelines?.length ? `${tool.description.trim()}\n\n- ${guidelines.join("\n- ")}` : tool.description,
		inputSchema: tool.parameters as CodemodeJsonSchema,
		outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? TEXT_OUTPUT_SCHEMA,
	};
}

export type PendingNamespace = DiscoveryNamespace & { wait(signal: AbortSignal): Promise<void> };

export interface ScriptContext {
	config: import("../../session/settings/types.ts").ToolPreferences["codemode"];
	appendEntry(customType: string, data: CodemodeStoreWrites): void;
	readonly tools: readonly ToolInfo[];
	readonly pending: readonly PendingNamespace[];
	sessionManager: Pick<SessionManager, "getBranch" | "getSessionId">;
	modelRegistry: CodemodeModelRuntime;
	executeTool(target: CallTarget, args: unknown, signal: AbortSignal): Promise<AgentToolCallOutcome>;
}
