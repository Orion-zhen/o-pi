import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { lspManager } from "../../../../src/harness/workspace/lsp/index.ts";
import type { FileCall } from "../../../../src/harness/tools/files/workspace/calls.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";
import type { CapturedResult } from "../../../helpers/tools.ts";
import { openFileTools, progressUpdate } from "./fixture.ts";

describe("file-tools extension mutation progress", () => {
	const workspace = useTempDir("o-pi-mutation-progress-");

	it("edit/write 在提交前报告实时 diff，并报告 LSP 后处理状态", async () => {
		const cwd = workspace.path;
		const { run, close } = openFileTools(cwd);
		const path = "a.ts";
		const afterMutation = vi.spyOn(lspManager, "afterMutation");

		async function check([tool, params]: Extract<FileCall, ["edit" | "write", unknown]>, content: string) {
			const gate = Promise.withResolvers<void>();
			let contentAtDiagnostics: string | undefined;
			afterMutation.mockImplementation(async () => {
				contentAtDiagnostics = await readFile(join(cwd, path), "utf8");
				await gate.promise;
				return { status: "clean", file_errors: 0, file_warnings: 0, baseline: "unknown", items: [] };
			});
			const mutation = tool === "edit" ? { replacements: 1 } : {};
			const progress = tool === "edit" ? "editing" : "writing";
			const complete = tool === "edit" ? "applied" : "written";
			const updates: CapturedResult[] = [];
			const pending = run(tool, params, { onUpdate: update => updates.push(update) });
			try {
				await vi.waitFor(() => {
					expect(updates).toEqual(expect.arrayContaining([
						progressUpdate({ status: progress, ...mutation, diff: expect.stringContaining(`+1 ${content.trim()}`) }),
						progressUpdate({ status: "post-processing", ...mutation, lsp: { status: "running", errors: 0, warnings: 0 } }),
					]));
					expect(contentAtDiagnostics).toBe(content);
				});
			} finally { gate.resolve(); }
			await expect(pending).resolves.toMatchObject({ details: { status: complete, lsp: { diagnostics: { status: "clean" } } } });
			expect(updates).toEqual(expect.arrayContaining([
				progressUpdate({ status: "post-processing", lsp: { status: "clean", errors: 0, warnings: 0 } }),
			]));
		}
		try {
			await check(["write", { path, content: "const value = 1;\n" }], "const value = 1;\n");
			await run("read", { path });
			await check(["edit", { path, edits: [{ old: "value = 1", new: "value = 2" }] }], "const value = 2;\n");
			const failedUpdates: CapturedResult[] = [];
			await expect(run("write", { path: ".", content: "invalid" }, { onUpdate: update => failedUpdates.push(update) }))
				.resolves.toMatchObject({ details: { status: "failed" } });
			expect(failedUpdates).toEqual([]);
		} finally {
			afterMutation.mockRestore();
			await close();
		}
	});
});
