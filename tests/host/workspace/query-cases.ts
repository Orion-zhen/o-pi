import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AppClient } from "../../../src/host/client.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";

export function workspaceQueryTests(context: () => { host: AppClient; cwd: string }) {
	describe("工作区查询边界", () => {
		it.skipIf(process.platform === "win32")("本机补全只返回整条路径可插入草稿的候选", async () => {
			const { host, cwd } = context();
			const prefix = "it's here/";
			await mkdir(path.join(cwd, prefix));
			for (const name of ['say "yes"', "two\nlines", "ok.txt"]) await writeFile(path.join(cwd, prefix, name), "");
			expect(await queryCurrent(host, { query: "files", prefix })).toEqual([{ label: "ok.txt", value: prefix + "ok.txt" }]);
		});

		it("LSP 查询检查当前工作区的命令，切换后拒绝旧目录", async () => {
			const { host, cwd } = context();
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
			await dispatchCurrent(host, { action: "workspace", path: next });
			await expect(host.query({ query: "lspServers", cwd }, null)).rejects.toThrow("工作区已切换");
			await expect(host.query({ query: "lspServers", cwd: next }, null)).resolves.toMatchObject({
				servers: [{ id: "local", transport: { executable: process.execPath } }],
			});
		});
		it("Git 状态与并发文件预览共享扫描，后续刷新仍读取外部变更", async () => {
			const { host, cwd } = context();
			await promisify(childProcess.execFile)("git", ["init", "-b", "main"], { cwd });
			await writeFile(path.join(cwd, "other.txt"), "other\n");
			const run = vi.spyOn(childProcess, "execFile");
			syncBuiltinESMExports();
			try {
				const scans = () => run.mock.calls.filter(([command, args]) => command === "git" && Array.isArray(args) && args.includes("status"));
				expect(await host.query({ query: "workspaceBranch", cwd }, null)).toBe("main");
				expect(scans()).toHaveLength(0);
				await Promise.all([
					host.query({ query: "workspaceGit", cwd }, null),
					host.query({ query: "previewFile", cwd, path: "input.txt" }, null),
					host.query({ query: "previewFile", cwd, path: "other.txt" }, null),
				]);
				expect(scans()).toHaveLength(1);
				await writeFile(path.join(cwd, "external.txt"), "external change\n");
				expect((await host.query({ query: "workspaceGit", cwd }, null))?.changes).toContainEqual({ path: "external.txt", status: "?" });
				expect(scans()).toHaveLength(2);
			} finally { run.mockRestore(); syncBuiltinESMExports(); }
		});
		it("模型运行期间可并发浏览目录和预览不同文件", async () => {
			const { host, cwd } = context();
			await writeFile(path.join(cwd, "other.txt"), "other\n");
			const prompt = dispatchCurrent(host, { action: "prompt", text: "执行真实工具", images: [], files: [], behavior: "followUp" });
			try {
				const [files, preview, other] = await Promise.all([
					host.query({ query: "workspaceFiles", cwd, path: "" }, null),
					host.query({ query: "previewFile", cwd, path: "input.txt" }, null),
					host.query({ query: "previewFile", cwd, path: "other.txt" }, null),
				]);
				expect(files).toContainEqual({ name: "input.txt", path: "input.txt", kind: "file" });
				expect(preview).toMatchObject({ path: "input.txt", content: { kind: "text", text: "input\n" } });
				expect(other).toMatchObject({ path: "other.txt", content: { kind: "text", text: "other\n" } });
			} finally { await prompt; }
		});

		it("切换工作区后拒绝旧请求，新工作区可预览本机目录内外的文件", async () => {
			const { host, cwd } = context();
			const next = path.join(cwd, "next");
			await mkdir(next);
			await writeFile(path.join(next, "next.txt"), "next workspace\n");
			await dispatchCurrent(host, { action: "workspace", path: next });
			await expect(host.query({ query: "workspaceBranch", cwd }, null)).rejects.toThrow("工作区已切换");
			await expect(host.query({ query: "previewFile", cwd, path: "input.txt" }, null)).rejects.toThrow();
			expect(await host.query({ query: "previewFile", cwd: next, path: path.join(cwd, "input.txt") }, null))
				.toMatchObject({ content: { kind: "text", text: "input\n" } });
			expect(await host.query({ query: "previewFile", cwd: next, path: "next.txt" }, null))
				.toMatchObject({ content: { kind: "text", text: "next workspace\n" } });
		});
	});
}
