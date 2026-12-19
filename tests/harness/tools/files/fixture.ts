import { expect } from "vitest";
import type { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import type { ToolContext } from "../../../../src/harness/session/tools/context.ts";
import type { FileCall } from "../../../../src/harness/tools/files/workspace/calls.ts";
import type { MutationProgressDetails } from "../../../../src/harness/tools/files/workspace/mutation/progress.ts";

import { createFileTools } from "../../../../src/harness/tools/files/register.ts";
import { bindFileWorkspace, localFileRoutes } from "../../../../src/harness/tools/files/workspace/bind.ts";
import { lspManager } from "../../../../src/harness/workspace/lsp/index.ts";

import { createTestSession } from "../../../helpers/session-manager.ts";
import { captureTools, type CapturedResult, type CapturedTool } from "../../../helpers/tools.ts";

export function localFileTools<T = CapturedTool>(append = (_type: string, _data: unknown): void => {}) {
	const { registered, register } = captureTools<T>();
	const files = createFileTools(register, append, bindFileWorkspace(localFileRoutes(lspManager)));
	return { registered, files };
}

export function openFileTools(cwd: string, session?: SessionManager) {
	const { registered, files } = localFileTools(session?.appendCustomEntry.bind(session));
	const ctx = {
		cwd, sessionManager: session ?? createTestSession(cwd),
		model: undefined, thinkingLevel: "off", signal: undefined, isProjectTrusted: () => true,
	} satisfies ToolContext;
	function run<Name extends FileCall[0]>(
		name: Name, params: Extract<FileCall, [Name, unknown]>[1],
		options: { id?: string; onUpdate?: (update: CapturedResult) => void } = {},
	) {
		return executeTool(registered, name, params, ctx, undefined, options.onUpdate, options.id);
	}
	return { files, run, restore: () => files.restore(ctx), close: () => files.close(ctx, session !== undefined) };
}

export function progressUpdate(details: Partial<MutationProgressDetails>) {
	return expect.objectContaining({ details: expect.objectContaining(details) });
}

export async function executeTool(
	registered: readonly CapturedTool[],
	name: string,
	params: unknown,
	ctx: { cwd: string; sessionManager: SessionManager },
	signal?: AbortSignal,
	onUpdate?: (result: CapturedResult) => void,
	id = `${name}-1`,
): Promise<CapturedResult> {
	const tool = registered.find((item) => item.name === name);
	if (!tool) throw new Error(`${name} execute not registered`);
	return tool.execute(id, params, signal, onUpdate, ctx);
}

export function textResult(result: CapturedResult): string {
	return result.content
		.filter((item): item is { type: string; text: string } => item.type === "text" && typeof item.text === "string")
		.map((item) => item.text)
		.join("\n");
}
