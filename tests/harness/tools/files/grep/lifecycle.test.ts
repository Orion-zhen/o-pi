import { renameSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalFileTools } from "../../../../../src/harness/tools/files/workspace/local-tools.ts";
import { deferredVoid } from "../../../../helpers/async.ts";
import { fileConfig } from "../../../../helpers/file-config.ts";
import { grepWorkspaceFiles } from "../../../../helpers/grep-tool.ts";
import { lspOperations } from "../../../../helpers/lsp.ts";
import { createGrepTestContext } from "./fixtures.ts";

const context = createGrepTestContext();

describe("grep 生命周期", () => {
	it("再次搜索时文件在枚举和读取之间被替换，不返回缓存的命中", async () => {
		const cwd = context.workspace, file = path.join(cwd, "service.ts"), replacement = path.join(cwd, "replacement.tmp");
		await writeFile(file, "export const before = 1;\n");
		await writeFile(replacement, "export const latest = 2;\n");
		let replace = false;
		const host = new LocalFileTools(lspOperations({ async prepareCodeAnalysis() {
			if (replace) renameSync(replacement, file);
		} }));
		try {
			const options = { cwd, config: await fileConfig(cwd), sessionId: "search" };
			const search = (query: string) => host.execute(["grep", { query, glob: "*.ts" }], options);
			expect(await search("before")).toMatchObject({ regions: [{ path: "service.ts", symbol: "before" }] });
			replace = true;
			expect(await search("before")).toMatchObject({ regions: [], stats: { skipped_files: { changed: 1 } } });
			replace = false;
			expect(await search("latest")).toMatchObject({ regions: [{ symbol: "latest" }] });
		} finally { host.dispose(); }
	});

	it("宿主关闭时取消等待 LSP 的搜索", async () => {
		const cwd = context.workspace, started = deferredVoid();
		await writeFile(path.join(cwd, "service.ts"), "export const target = true;\n");
		const host = new LocalFileTools(lspOperations({ async codeAnalysis({ signal }) {
			if (!signal) throw new Error("缺少取消信号");
			started.resolve();
			await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
			return undefined;
		} }));
		try {
			const search = host.execute(["grep", { query: "target" }], { cwd, config: await fileConfig(cwd), sessionId: "search" });
			await started.promise;
			host.dispose();
			await expect(search).resolves.toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		} finally { host.dispose(); }
	});

	it("取消多文件耗时正则搜索后，下一次搜索仍返回各文件的命中", async () => {
		const cwd = context.workspace;
		const files = ["a.txt", "b.txt", "c.txt"];
		await Promise.all(files.map(file => writeFile(path.join(cwd, file), `${"a".repeat(40)}!\nword word\n`)));
		const result = await grepWorkspaceFiles(cwd, { query: "^(a+)+$" }, AbortSignal.timeout(300));
		expect(result).toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		expect(await grepWorkspaceFiles(cwd, { query: "(?<term>word) \\k<term>" })).toMatchObject({
			regions: files.map(path => ({ path, match_lines: [2] })),
		});
	});
});
