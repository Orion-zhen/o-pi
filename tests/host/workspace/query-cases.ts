import { host, cwd, send, dispatch, query } from "../app-fixture.ts";
import { execGit } from "../../helpers/git.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("工作区查询边界", () => {
	it.skipIf(process.platform === "win32")("本机补全只返回整条路径可插入草稿的候选", async () => {
		const prefix = "it's here/";
		await mkdir(path.join(cwd, prefix));
		for (const name of ['say "yes"', "two\nlines", "ok.txt"]) await writeFile(path.join(cwd, prefix, name), "");
		expect(await query({ query: "files", prefix })).toEqual([{ label: "ok.txt", value: prefix + "ok.txt" }]);
	});

	it("LSP 查询检查当前工作区的命令，切换后拒绝旧目录", async () => {
		const config = await host.query({ query: "moduleConfig", id: "lsp" }, null);
		await writeFile(config.path, JSON.stringify({ servers: {
			local: { command: ["definitely-missing-gui-lsp"], languages: { typescript: "*.ts" } },
		} }));
		await expect(host.query({ query: "lspServers", cwd }, null)).resolves.toMatchObject({
			servers: [{ id: "local", transport: { executable: null } }],
		});
		const next = path.join(cwd, "next");
		const project = path.join(next, ".pi", "configs");
		await mkdir(project, { recursive: true });
		await writeFile(path.join(project, "lsp.jsonc"), JSON.stringify({ servers: { local: { command: [process.execPath] } } }));
		await dispatch({ action: "workspace", path: next });
		await expect(host.query({ query: "lspServers", cwd }, null)).rejects.toThrow("工作区已切换");
		await expect(host.query({ query: "lspServers", cwd: next }, null)).resolves.toMatchObject({
			servers: [{ id: "local", transport: { executable: process.execPath } }],
		});
	});

	it("模型运行期间并发读取文件树、Git 状态和预览，刷新后可见外部变更", async () => {
		await execGit(cwd, ["init", "-b", "main"]);
		expect(await host.query({ query: "workspaceBranch", cwd }, null)).toBe("main");
		await writeFile(path.join(cwd, "other.txt"), "other\n");
		const running = send("执行真实工具");
		try {
			const [files, git, preview, other] = await Promise.all([
				host.query({ query: "workspaceFiles", cwd, path: "" }, null),
				host.query({ query: "workspaceGit", cwd }, null),
				host.query({ query: "previewFile", cwd, path: "input.txt" }, null),
				host.query({ query: "previewFile", cwd, path: "other.txt" }, null),
			]);
			expect(files).toContainEqual({ name: "input.txt", path: "input.txt", kind: "file" });
			expect(git?.changes).toContainEqual({ path: "input.txt", status: "?" });
			expect(preview).toMatchObject({ content: { kind: "text", text: "input\n" }, diffs: [{ title: "未跟踪" }] });
			expect(other).toMatchObject({ content: { kind: "text", text: "other\n" }, diffs: [{ title: "未跟踪" }] });
		} finally { await running; }
		await writeFile(path.join(cwd, "external.txt"), "external change\n");
		expect((await host.query({ query: "workspaceGit", cwd }, null))?.changes).toContainEqual({ path: "external.txt", status: "?" });
	});

	it("切换工作区后拒绝旧请求，新工作区可预览本机目录内外的文件", async () => {
		const next = path.join(cwd, "next");
		await mkdir(next);
		await writeFile(path.join(next, "next.txt"), "next workspace\n");
		await dispatch({ action: "workspace", path: next });
		await expect(host.query({ query: "workspaceBranch", cwd }, null)).rejects.toThrow("工作区已切换");
		await expect(host.query({ query: "previewFile", cwd, path: "input.txt" }, null)).rejects.toThrow();
		expect(await host.query({ query: "previewFile", cwd: next, path: path.join(cwd, "input.txt") }, null))
			.toMatchObject({ content: { kind: "text", text: "input\n" } });
		expect(await host.query({ query: "previewFile", cwd: next, path: "next.txt" }, null))
			.toMatchObject({ content: { kind: "text", text: "next workspace\n" } });
	});
});
