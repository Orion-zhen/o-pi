import { readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import { NodeNativeFileSystem } from "../../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { deferredVoid } from "../../../helpers/async.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";
import { lspOperations } from "../../../helpers/lsp.ts";

const temp = useTempDir("o-pi-file-host-");
useTestConfigs();
let host: LocalFileTools;
beforeEach(() => {
	host = new LocalFileTools();
});
afterEach(() => { host.dispose(); vi.restoreAllMocks(); });

async function session(sessionId: string) {
	return { cwd: temp.path, config: await fileConfig(temp.path), sessionId };
}

const edits = [{ old: "before", new: "after" }];

describe("文件工具会话", () => {
	it.skipIf(process.platform === "win32")("同会话按真实路径共享已读版本，不同会话隔离", async () => {
		await writeFile(path.join(temp.path, "file.txt"), "before");
		await symlink(path.join(temp.path, "file.txt"), path.join(temp.path, "alias.txt"));
		const one = await session("one");
		await host.execute(["read", { path: "file.txt" }], one);
		const edit = { path: "alias.txt", edits };
		await expect(host.execute(["edit", edit], await session("two"))).resolves.toMatchObject({ error: { code: "READ_REQUIRED" } });
		await expect(host.execute(["edit", edit], one)).resolves.toMatchObject({ status: "applied" });
		expect(await readFile(path.join(temp.path, "file.txt"), "utf8")).toBe("after");
	});

	it("读操作等待 LSP 期间同会话写入，慢读不覆盖新版本", async () => {
		const started = deferredVoid(), resume = deferredVoid();
		host.dispose();
		host = new LocalFileTools(lspOperations({ async documentAnalysis() {
			started.resolve(); await resume.promise; return undefined;
		} }));
		const one = await session("one"), file = "code.ts";
		await writeFile(path.join(temp.path, file), "const value = 1;\n");
		const reading = host.execute(["read", { path: file, lines: "1" }], one);
		await started.promise;
		try { await host.execute(["write", { path: file, content: "const value = 2;\n" }], one); }
		finally { resume.resolve(); }
		expect(await reading).toMatchObject({ segments: [{ content: "const value = 1;\n" }] });
		expect(await host.execute(["edit", { path: file, edits: [{ old: "2", new: "3" }] }], one)).toMatchObject({ status: "applied" });
	});

	it("编辑预备完成后取消，不修改目标", async () => {
		const one = await session("one"), controller = new AbortController();
		await host.execute(["write", { path: "file.txt", content: "before" }], one);
		const result = await host.execute(["edit", { path: "file.txt", edits }], { ...one, signal: controller.signal }, {
			id: "edit", onUpdate: () => controller.abort(),
		});
		expect(result).toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		expect(await readFile(path.join(temp.path, "file.txt"), "utf8")).toBe("before");
	});

	it("提交后取消仍记录版本，下一次 edit 不会误报未读", async () => {
		const one = await session("one"), controller = new AbortController();
		const replace = NodeNativeFileSystem.prototype.atomicReplace;
		vi.spyOn(NodeNativeFileSystem.prototype, "atomicReplace").mockImplementationOnce(async function (this: NodeNativeFileSystem, file, bytes, options) {
			const result = await replace.call(this, file, bytes, options);
			controller.abort();
			return result;
		});
		await expect(host.execute(["write", { path: "file.txt", content: "before" }], { ...one, signal: controller.signal }))
			.resolves.toMatchObject({ status: "written" });
		await expect(host.execute(["edit", { path: "file.txt", edits }], one)).resolves.toMatchObject({ status: "applied" });
	});

	it("关闭宿主取消在途调用并拒绝新调用", async () => {
		const one = await session("one");
		const opening = host.execute(["find", { query: "file.txt" }], one);
		host.dispose();
		await expect(opening).resolves.toMatchObject({ error: { code: "OPERATION_ABORTED" } });
		await expect(host.execute(["find", { query: "file.txt" }], one)).resolves.toMatchObject({ error: { code: "OPERATION_ABORTED" } });
	});
});
