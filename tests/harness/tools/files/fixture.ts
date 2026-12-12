import type { SessionManager } from "../../../../src/harness/session/history/manager.ts";

import { createFileTools } from "../../../../src/harness/tools/files/register.ts";
import { bindFileWorkspace, localFileRoutes } from "../../../../src/harness/tools/files/workspace/bind.ts";
import { lspManager } from "../../../../src/harness/workspace/lsp/index.ts";

import { captureTools, type CapturedResult, type CapturedTool } from "../../../helpers/tools.ts";

export function localFileTools<T = CapturedTool>(append = (_type: string, _data: unknown): void => {}) {
	const { registered, register } = captureTools<T>();
	const files = createFileTools(register, append, bindFileWorkspace(localFileRoutes(lspManager)));
	return { registered, files: files as Record<keyof typeof files, (...args: unknown[]) => unknown> };
}

export async function executeTool(
	registered: readonly CapturedTool[],
	name: string,
	params: unknown,
	ctx: { cwd: string; sessionManager: SessionManager },
	signal?: AbortSignal,
	onUpdate?: (result: CapturedResult) => void,
): Promise<CapturedResult> {
	const tool = registered.find((item) => item.name === name);
	if (!tool) throw new Error(`${name} execute not registered`);
	return tool.execute(`${name}-1`, params, signal, onUpdate, ctx);
}

export function textResult(result: CapturedResult): string {
	return result.content
		.filter((item): item is { type: string; text: string } => item.type === "text" && typeof item.text === "string")
		.map((item) => item.text)
		.join("\n");
}
