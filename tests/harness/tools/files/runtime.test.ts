import { readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileToolsHostOpenOptions } from "../../../../src/harness/tools/files/runtime/host.ts";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import { NodeNativeFileSystem } from "../../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";
import { lspOperations } from "../../../helpers/lsp.ts";

const temp = useTempDir("o-pi-file-host-");
useTestConfigs();
let host: LocalFileTools;
let options: FileToolsHostOpenOptions;
beforeEach(async () => {
	host = new LocalFileTools();
	options = { cwd: temp.path, config: await fileConfig(temp.path) };
});
afterEach(() => { host.dispose(); vi.restoreAllMocks(); });

const edits = [{ old: "before", new: "after" }];

describe("文件工具会话", () => {
	it("同一工作区的不同会话端点不共享已读版本", async () => {
		const other = new LocalFileTools();
		try {
			const file = "file.txt";
			await writeFile(path.join(temp.path, file), "before");
			await host.execute(["read", { path: file }], options);
			await expect(other.execute(["edit", { path: file, edits }], options)).resolves.toMatchObject({ error: { code: "READ_REQUIRED" } });
			await expect(host.execute(["edit", { path: file, edits }], options)).resolves.toMatchObject({ status: "applied" });
		} finally { other.dispose(); }
	});

	it.skipIf(process.platform === "win32")("同会话按真实路径共享已读版本", async () => {
		await writeFile(path.join(temp.path, "file.txt"), "before");
		await symlink(path.join(temp.path, "file.txt"), path.join(temp.path, "alias.txt"));
		await host.execute(["read", { path: "file.txt" }], options);
		const edit = { path: "alias.txt", edits };
		await expect(host.execute(["edit", edit], options)).resolves.toMatchObject({ status: "applied" });
		expect(await readFile(path.join(temp.path, "file.txt"), "utf8")).toBe("after");
	});

	it("读操作等待 LSP 期间同会话写入，慢读不覆盖新版本", async () => {
		const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
		host.dispose();
		host = new LocalFileTools(lspOperations({ async documentAnalysis() {
			started.resolve(); await resume.promise; return undefined;
		} }));
		const file = "code.ts";
		await writeFile(path.join(temp.path, file), "const value = 1;\n");
		const reading = host.execute(["read", { path: file, lines: "1" }], options);
		await started.promise;
		try { await host.execute(["write", { path: file, content: "const value = 2;\n" }], options); }
		finally { resume.resolve(); }
		expect(await reading).toMatchObject({ segments: [{ content: "const value = 1;\n" }] });
		expect(await host.execute(["edit", { path: file, edits: [{ old: "2", new: "3" }] }], options)).toMatchObject({ status: "applied" });
	});

	it("编辑预备完成后取消，不修改目标", async () => {
		const controller = new AbortController();
		await host.execute(["write", { path: "file.txt", content: "before" }], options);
		const result = await host.execute(["edit", { path: "file.txt", edits }], { ...options, signal: controller.signal }, {
			id: "edit", onUpdate: () => controller.abort(),
		});
		expect(result).toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		expect(await readFile(path.join(temp.path, "file.txt"), "utf8")).toBe("before");
	});

	it("提交后取消仍记录版本，下一次 edit 不会误报未读", async () => {
		const controller = new AbortController();
		const replace = NodeNativeFileSystem.prototype.atomicReplace;
		vi.spyOn(NodeNativeFileSystem.prototype, "atomicReplace").mockImplementationOnce(async function (this: NodeNativeFileSystem, file, bytes, options) {
			await replace.call(this, file, bytes, options);
			controller.abort();
		});
		await expect(host.execute(["write", { path: "file.txt", content: "before" }], { ...options, signal: controller.signal }))
			.resolves.toMatchObject({ status: "written" });
		await expect(host.execute(["edit", { path: "file.txt", edits }], options)).resolves.toMatchObject({ status: "applied" });
	});

	it("关闭宿主取消在途调用并拒绝新调用", async () => {
		const opening = host.execute(["find", { query: "file.txt" }], options);
		host.dispose();
		await expect(opening).resolves.toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		await expect(host.execute(["find", { query: "file.txt" }], options)).resolves.toMatchObject({ error: { code: "OPERATION_ABORTED" } });
	});
});
