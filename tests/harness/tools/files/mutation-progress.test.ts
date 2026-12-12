import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { lspManager as lspFileHooks } from "../../../../src/harness/workspace/lsp/index.ts";
import type { LspDiagnosticsSummary as DiagnosticsSummary } from "../../../../src/harness/workspace/lsp/types.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";
import { localFileTools, executeTool } from "./fixture.ts";
import { createTestSession } from "../../../helpers/session-manager.ts";
import type { CapturedResult } from "../../../helpers/tools.ts";

const cleanDiagnostics: DiagnosticsSummary = {
	status: "clean",
	file_errors: 0,
	file_warnings: 0,
	baseline: "unknown",
	items: [],
};

describe("file-tools extension mutation progress", () => {
	const workspace = useTempDir("o-pi-mutation-progress-");

	it("edit/write 在提交前报告实时 diff，并报告 LSP 后处理状态", async () => {
		const { registered, files } = localFileTools();
		const cwd = workspace.path;
		const ctx = { cwd, sessionManager: createTestSession(cwd) };
		const originalAfterMutation = lspFileHooks.afterMutation;
		try {
			for (const operation of [
				{
					tool: "write",
					params: { path: "a.ts", content: "const value = 1;\n" },
					progress: "writing", complete: "written", content: "const value = 1;\n",
				},
				{
					tool: "edit",
					params: { path: "a.ts", edits: [{ old: "value = 1", new: "value = 2" }] },
					progress: "editing", complete: "applied", content: "const value = 2;\n", replacements: 1,
				},
			] as const) {
				if (operation.tool === "edit") await executeTool(registered, "read", { path: "a.ts" }, ctx);
				const mutation = "replacements" in operation ? { replacements: operation.replacements } : {};
				let release: (() => void) | undefined;
				const gate = new Promise<void>((resolve) => { release = resolve; });
				let contentAtDiagnostics: string | undefined;
				lspFileHooks.afterMutation = async () => {
					contentAtDiagnostics = await readFile(join(cwd, "a.ts"), "utf8");
					await gate;
					return cleanDiagnostics;
				};
				const updates: CapturedResult[] = [];
				const toolCallId = `${operation.tool}-1`;
				await files.messageEnd({ message: { role: "assistant", content: [
					{ type: "toolCall", id: toolCallId, name: operation.tool, arguments: operation.params },
				] } });
				await files.toolStart({ toolCallId });
				const pending = executeTool(registered, operation.tool, operation.params, ctx, undefined, (update) => updates.push(update));
				await vi.waitFor(() => {
					expect(updates).toEqual(expect.arrayContaining([
						expect.objectContaining({ details: expect.objectContaining({
							status: operation.progress,
							...mutation,
							diff: expect.stringContaining(`+1 ${operation.content.trim()}`),
						}) }),
						expect.objectContaining({ details: expect.objectContaining({
							status: "post-processing",
							...mutation,
							lsp: { status: "running", errors: 0, warnings: 0 },
						}) }),
					]));
					expect(contentAtDiagnostics).toBe(operation.content);
				});
				release?.();
				await expect(pending).resolves.toMatchObject({
					details: { status: operation.complete, lsp: { diagnostics: { status: "clean" } } },
				});
				expect(updates).toEqual(expect.arrayContaining([
					expect.objectContaining({ details: expect.objectContaining({
						status: "post-processing",
						lsp: { status: "clean", errors: 0, warnings: 0 },
					}) }),
				]));
			}

			const failedUpdates: CapturedResult[] = [];
			await expect(executeTool(registered, "write", { path: ".", content: "invalid" }, ctx, undefined, (update) => failedUpdates.push(update)))
				.resolves.toMatchObject({ details: { status: "failed" } });
			expect(failedUpdates).toEqual([]);
		} finally {
			lspFileHooks.afterMutation = originalAfterMutation;
			await files.close({ reason: "quit" }, ctx);
		}
	});
});
