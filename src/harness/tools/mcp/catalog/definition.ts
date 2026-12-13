import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { contentText, type JsonValue } from "@earendil-works/pi-ai";
import {
	type CallToolResult,
	createMcpResultSchema,
	isMcpInputSchemaDeclarable,
	limitMcpContent,
	type McpRequestOptions,
	type Tool as McpTool,
	normalizeMcpInputSchema,
	toMcpModelContent,
} from "@earendil-works/pi-mcp";
import { Type, type TSchema } from "typebox";
import type { DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";
import { READ_MCP_RESOURCE_TOOL, type McpExposure } from "../types.ts";
import { writeOutputFile } from "../../codemode/output-file.ts";

export function toToolExposure(exposure: McpExposure): McpExposure {
	return exposure === "codemode" ? "deferred" : exposure;
}

export interface McpToolDetails {
	server: string;
	tool: string;
	fullOutputPath?: string;
}

type ToolAnnotations = Partial<Record<typeof ANNOTATION_HINTS[number], boolean>>;
export interface McpDefinition<T extends TSchema = TSchema> extends AgentTool<T, McpToolDetails> {
	exposure: McpExposure;
	scriptOnly?: true;
	namespace?: DiscoveryNamespace;
	annotations?: ToolAnnotations;
	outputSchema: TSchema;
}

export function saveToTempFile(data: string | Uint8Array, extension: string): Promise<string> {
	return writeOutputFile("pi-mcp", extension, data);
}

export interface McpToolCaller {
	callTool(name: string, args: Record<string, unknown>, options: McpRequestOptions): Promise<CallToolResult>;
}

async function convertMcpResult(
	server: string,
	tool: string,
	result: CallToolResult,
	readableResources: boolean,
): Promise<AgentToolResult<McpToolDetails>> {
	const converted = await toMcpModelContent(server, result, {
		saveOutput: saveToTempFile,
		...(readableResources ? { readResourceTool: READ_MCP_RESOURCE_TOOL } : {}),
	});
	if (result.isError && contentText(converted) === "") {
		converted.push({ type: "text", text: `MCP tool ${server}/${tool} returned an error` });
	}
	const { content, fullOutputPath } = await limitMcpContent(converted, saveToTempFile);
	const { _meta: _ignored, ...scriptResult }: Record<string, unknown> = { ...result };
	return {
		content,
		details: { server, tool, ...(fullOutputPath ? { fullOutputPath } : {}) },
		structuredContent: scriptResult as JsonValue,
		...(result.isError ? { isError: true } : {}),
	};
}

const ANNOTATION_HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

function toToolAnnotations(tool: McpTool): ToolAnnotations | undefined {
	const annotations: ToolAnnotations = {};
	for (const hint of ANNOTATION_HINTS) {
		const value = tool.annotations?.[hint];
		if (typeof value === "boolean") annotations[hint] = value;
	}
	return Object.keys(annotations).length > 0 ? annotations : undefined;
}

export function createMcpToolDefinition(options: {
	server: string;
	tool: McpTool;
	name: string;
	exposure: McpExposure;
	namespace: DiscoveryNamespace;
	timeoutMs: number;
	getClient(): McpToolCaller;
	readableResources(): boolean;
}): McpDefinition {
	const { server, tool } = options;
	const title = tool.title ?? tool.annotations?.title;
	const annotations = toToolAnnotations(tool);
	const scriptOnly = !isMcpInputSchemaDeclarable(tool.inputSchema);
	const label = `${server}/${tool.name}`;
	return {
		name: options.name,
		label,
		description: tool.description?.trim() || title || `MCP tool ${tool.name} from server ${server}`,
		parameters: Type.Unsafe(normalizeMcpInputSchema(tool.inputSchema)),
		outputSchema: Type.Unsafe(createMcpResultSchema(tool.outputSchema)),
		exposure: scriptOnly && options.exposure === "direct" ? "codemode" : toToolExposure(options.exposure),
		...(scriptOnly && { scriptOnly: true }),
		namespace: options.namespace,
		...(annotations ? { annotations } : {}),
		async execute(_toolCallId, params, signal, onUpdate) {
			const client = options.getClient();
			const result = await client.callTool(tool.name, (params ?? {}) as Record<string, unknown>, {
				...(signal && { signal }),
				timeoutMs: options.timeoutMs,
				onProgress: (progress) => {
					const total = progress.total === undefined ? "" : `/${progress.total}`;
					const text = progress.message ?? `Progress ${progress.progress}${total}`;
					onUpdate?.({ content: [{ type: "text", text }], details: { server, tool: tool.name } });
				},
			});
			return convertMcpResult(server, tool.name, result, options.readableResources());
		},
	};
}
