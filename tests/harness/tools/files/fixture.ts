import type { SessionEntry } from "../../../../src/harness/session/history/types.ts";

import { createFileTools } from "../../../../src/harness/tools/files/register.ts";
import { bindFileWorkspace, localFileRoutes } from "../../../../src/harness/tools/files/workspace/bind.ts";
import { lspManager } from "../../../../src/harness/workspace/lsp/index.ts";

import { captureTools, type CapturedTool } from "../../../helpers/tools.ts";

export function localFileTools<T = CapturedTool>(append = (_type: string, _data: unknown): void => {}) {
	const { registered, add } = captureTools<T>();
	const files = createFileTools(add, append, bindFileWorkspace(localFileRoutes(lspManager)));
	return { registered, files: files as Record<keyof typeof files, (...args: unknown[]) => unknown> };
}

export type ExecuteResult = { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: unknown; structuredContent?: unknown };
export interface ExecuteToolContext {
	cwd: string;
	sessionManager: { getSessionId(): string; getBranch(): SessionEntry[]; getLeafId(): string | null; getEntry(id: string): SessionEntry | undefined };
	model?: { api: string; input: string[] };
}

export type ExecuteTool = (
	toolCallId: string,
	params: unknown,
	signal: AbortSignal | undefined,
	onUpdate: ((result: ExecuteResult) => void) | undefined,
	ctx: ExecuteToolContext,
) => Promise<ExecuteResult>;

export async function executeTool(
	registered: Array<{ name: string; execute?: ExecuteTool }>,
	name: string,
	params: unknown,
	ctx: ExecuteToolContext,
	signal?: AbortSignal,
	onUpdate?: (result: ExecuteResult) => void,
): Promise<ExecuteResult> {
	const tool = registered.find((item) => item.name === name);
	if (tool?.execute === undefined) throw new Error(`${name} execute not registered`);
	return tool.execute(`${name}-1`, params, signal, onUpdate, ctx);
}

export function textResult(result: ExecuteResult): string {
	return result.content
		.filter((item): item is { type: string; text: string } => item.type === "text" && typeof item.text === "string")
		.map((item) => item.text)
		.join("\n");
}
