import { execFile } from "node:child_process";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuiHost } from "../../../../src/gui/host/host.ts";
import { listWorkspaceFiles, previewWorkspaceFile } from "../../../../src/gui/host/workspace/workspace-files.ts";
import { startTestSshd } from "../../../helpers/sshd.ts";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { completeWorkspacePaths } from "../../../../src/harness/workspace/filesystem/services/path-completion.ts";
import { canReferenceFile } from "../../../../src/gui/shared/file-reference.ts";
import { localWorktree } from "../../../../src/gui/host/workspace/worktree.ts";
import { readWorkspaceGit } from "../../../../src/gui/host/workspace/workspace-git.ts";
import { fileGitState, indexWorkspaceGit } from "../../../../src/gui/frontend/features/workspace/git.ts";
import { workspaceTreeRows } from "../../../../src/gui/frontend/features/workspace/workspace-tree-rows.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-workspace-files-");
let cwd: string;
let tree: ReturnType<typeof localWorktree>;
let host: GuiHost;
const previewFile = (name: string) => previewWorkspaceFile(tree, name, host.workbenchSignal, host.workspaceGit(cwd, tree));
const signal = new AbortController().signal;
const git = async (...args: string[]) => promisify(execFile)("git", args, { cwd });
const put = async (name: string, text: string | Buffer) => {
	await mkdir(path.dirname(path.join(cwd, name)), { recursive: true });
	await writeFile(path.join(cwd, name), text);
};
beforeEach(async () => {
	cwd = path.join(temp.path, "project");
	await mkdir(cwd);
	tree = localWorktree(cwd);
	host = new GuiHost();
});
afterEach(() => host.dispose());

async function repository() {
	await git("init", "-b", "main");
	await git("config", "user.name", "GUI Test");
	await git("config", "user.email", "gui@example.invalid");
	await git("config", "core.autocrlf", "false");
	await put(".gitignore", "node_modules/\ndist/\n*.log\n");
	await put("src/修改.ts", "original\n");
	await put("docs/deleted.md", "delete this\n");
	await put("old name.txt", "rename this\n");
	await git("add", ".");
	await git("commit", "--no-gpg-sign", "-m", "initial");
}

describe("工作台文件与 Git 只读流程", () => {
	it.each(["local", ...(process.env.OPI_TEST_SSHD === "1" ? ["ssh"] : [])])("%s 工作区按同一规则补全并返回 Git 状态", async mode => {
		const sshd = mode === "ssh" ? await startTestSshd() : undefined;
		try {
			const workspace = sshd && await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: sshd.root });
			try {
				const project = workspace ?? tree;
				const complete = async (prefix: string) => (await completeWorkspacePaths(project, prefix, canReferenceFile)).map(item => item.value);
				await mkdir(path.join(project.root, "sub"));
				const names = Array.from({ length: 45 }, (_, i) => `part-File-${100 + i}`);
				await Promise.all(names.map(name => writeFile(path.join(project.root, "sub", name), "")));
				expect(await complete("sub/fILe")).toEqual(names.slice(0, 40).map(name => `sub/${name}`));
				await promisify(execFile)("git", ["init", "-b", "main"], { cwd: project.root });
				expect(await complete("")).toEqual(["sub/"]);
				expect(await readWorkspaceGit(project, signal)).toEqual({ branch: "main", changes: names.map(name => ({ path: `sub/${name}`, status: "?" })), ignored: [] });
			} finally { await workspace?.dispose(); }
		} finally { await sshd?.dispose(); }
	});

	it("普通目录正常浏览、预览，文件和目录按层加载", async () => {
		const text = "export const answer = 42;\n" + "中文内容".repeat(1000);
		await put("src/main.ts", text);
		await put(".env", "EXAMPLE=1\n");
		expect(await readWorkspaceGit(tree, signal)).toBeNull();
		expect(await listWorkspaceFiles(tree, "")).toEqual([
			{ name: "src", path: "src", kind: "directory" },
			{ name: ".env", path: ".env", kind: "file" },
		]);
		expect(await listWorkspaceFiles(tree, "src")).toEqual([{ name: "main.ts", path: "src/main.ts", kind: "file" }]);
		expect(await previewFile("src/main.ts")).toEqual({ path: "src/main.ts", content: { kind: "text", text }, diffs: [] });
	});

	it("忽略目录仍可浏览，变更、重命名、删除和未跟踪文件都有真实状态", async () => {
		await repository();
		await put("node_modules/pkg/index.js", "ignored dependency\n");
		await put("dist/build.log", "ignored output\n");
		await put("src/修改.ts", "changed\n");
		await put("new 中文.txt", "new file\n");
		await git("mv", "old name.txt", "renamed name.txt");
		await rm(path.join(cwd, "docs"), { recursive: true });
		const status = await readWorkspaceGit(tree, signal);
		expect(status?.branch).toBe("main");
		expect(status?.changes).toEqual(expect.arrayContaining([
			{ path: "src/修改.ts", status: "M" }, { path: "new 中文.txt", status: "?" },
			{ path: "docs/deleted.md", status: "D" },
			{ path: "renamed name.txt", originalPath: "old name.txt", status: "R" },
		]));
		expect(fileGitState("node_modules/pkg/index.js", indexWorkspaceGit(status)).ignored).toBe(true);
		expect(fileGitState("src", indexWorkspaceGit(status)).descendants).toBe(1);
		expect((await listWorkspaceFiles(tree, "")).map((entry) => entry.name)).toContain("node_modules");
		expect((await listWorkspaceFiles(tree, "node_modules/pkg")).map((entry) => entry.name)).toEqual(["index.js"]);
		expect(await previewFile("node_modules/pkg/index.js")).toMatchObject({ content: { kind: "text", text: "ignored dependency\n" }, diffs: [] });
		const deleted = await previewFile("docs/deleted.md");
		expect(deleted.content.kind).toBe("deleted");
		expect(deleted.diffs[0]?.text).toContain("-delete this");
		const renamed = await previewFile("renamed name.txt");
		expect(renamed.diffs[0]?.text).toContain("rename from old name.txt");
		const untracked = await previewFile("new 中文.txt");
		expect(untracked.diffs[0]?.text).toContain("+new file");
	});

	it("文件树索引保留删除目录、祖先计数和忽略状态，只展开可见分支", async () => {
		await repository();
		await rm(path.join(cwd, "docs"), { recursive: true });
		await put("src/new/deep.ts", "new\n");
		await put("src/修改.ts", "changed\n");
		await put("node_modules/pkg/index.js", "ignored\n");
		const index = indexWorkspaceGit(await readWorkspaceGit(tree, signal));
		const directories = {
			"": { state: "ready" as const, value: await listWorkspaceFiles(tree, "") },
			src: { state: "ready" as const, value: await listWorkspaceFiles(tree, "src") },
			"src/new": { state: "ready" as const, value: await listWorkspaceFiles(tree, "src/new") },
		};
		const rows = workspaceTreeRows(directories, new Set(["docs", "src", "src/new"]), index);
		expect(rows.find((row) => row.key === "docs/deleted.md")).toMatchObject({ kind: "entry", depth: 1, entry: { virtual: true }, state: { change: { status: "D" } } });
		expect(rows.find((row) => row.key === "src")).toMatchObject({ state: { descendants: 2 } });
		expect(rows.find((row) => row.key === "src/new/deep.ts")).toMatchObject({ depth: 2, state: { change: { status: "?" } } });
		expect(fileGitState("node_modules/pkg/index.js", index).ignored).toBe(true);
		expect(fileGitState("node_modules-other/index.js", index).ignored).toBe(false);
		expect(workspaceTreeRows(directories, new Set(["src/new"]), index).some((row) => row.key.startsWith("src/"))).toBe(false);
	});

	it("暂存和未暂存差异分别保留，预览不会修改索引", async () => {
		await repository();
		await put("src/修改.ts", "staged\n");
		await git("add", "src/修改.ts");
		await put("src/修改.ts", "working\n");
		const before = (await git("status", "--porcelain=v1")).stdout;
		const preview = await previewFile("src/修改.ts");
		expect(preview.diffs.map((part) => part.title)).toEqual(["已暂存", "未暂存"]);
		expect(preview.diffs[0]?.text).toContain("+staged");
		expect(preview.diffs[1]?.text).toContain("+working");
		expect((await git("status", "--porcelain=v1")).stdout).toBe(before);
	});

	it("仓库子目录、符号链接工作区和 detached HEAD 都使用正确的相对路径", async () => {
		await repository();
		await put("src/修改.ts", "changed\n");
		await git("checkout", "--detach");
		const nested = await readWorkspaceGit(localWorktree(path.join(cwd, "src")), signal);
		expect(nested?.branch).toMatch(/^detached /);
		expect(nested?.changes).toEqual([{ path: "修改.ts", status: "M" }]);
		const linked = path.join(temp.path, "linked-project");
		await symlink(cwd, linked, "dir");
		expect((await readWorkspaceGit(localWorktree(linked), signal))?.changes).toEqual([{ path: "src/修改.ts", status: "M" }]);
		await git("mv", "src/修改.ts", "src/新名字.ts");
		expect((await readWorkspaceGit(localWorktree(path.join(linked, "src")), signal))?.changes).toEqual([
			{ path: "新名字.ts", originalPath: "修改.ts", status: "R" },
		]);
	});

	it("尚无提交的仓库可显示分支和暂存差异，特殊文件名不作为 Git 参数解析", async () => {
		await git("init", "-b", "main");
		const name = process.platform === "win32" ? "[ab].txt" : ":(glob)*.txt";
		await put(name, "literal file\n");
		await git("--literal-pathspecs", "add", "--", name);
		expect((await readWorkspaceGit(tree, signal))?.branch).toBe("main");
		expect((await previewFile(name)).diffs[0]?.text).toContain("+literal file");
	});

	it("拒绝越界和外部符号链接，内部文件链接可读", async () => {
		await put("safe.txt", "inside\n");
		await writeFile(path.join(temp.path, "secret.txt"), "outside\n");
		await symlink(path.join(temp.path, "secret.txt"), path.join(cwd, "external"));
		await symlink(path.join(temp.path), path.join(cwd, "external-dir"), "dir");
		await symlink(path.join(cwd, "safe.txt"), path.join(cwd, "internal"));
		await expect(previewFile("../secret.txt")).rejects.toThrow();
		await expect(previewFile("external")).rejects.toThrow();
		await expect(listWorkspaceFiles(tree, "external-dir")).rejects.toThrow();
		await expect(previewFile("external-dir/missing.txt")).rejects.toThrow();
		await expect(previewFile(path.join(cwd, "safe.txt"))).rejects.toThrow();
		expect((await previewFile("internal")).content).toEqual({ kind: "text", text: "inside\n" });
	});

	it("Git 删除项的父目录被换成外部链接时仍拒绝预览", async () => {
		await repository();
		await rm(path.join(cwd, "docs"), { recursive: true });
		await symlink(temp.path, path.join(cwd, "docs"), "dir");
		await expect(readWorkspaceGit(tree, signal)).resolves.toMatchObject({
			changes: expect.arrayContaining([{ path: "docs/deleted.md", status: "D" }]),
		});
		await expect(previewFile("docs/deleted.md")).rejects.toThrow("超出当前工作区");
	});

	it("文本边界完整预览，超限和非法编码明确拒绝，取消会终止读取", async () => {
		for (const size of [0, 8192, 512 * 1024]) {
			const text = "x".repeat(size);
			await put("boundary.txt", text);
			expect((await previewFile("boundary.txt")).content).toEqual({ kind: "text", text });
		}
		await put("large.txt", "x".repeat(512 * 1024 + 1));
		await put("binary.bin", Buffer.from([0, 1, 2, 3]));
		await put("encoding.txt", Buffer.from([255, 254, 253]));
		for (const name of ["large.txt", "binary.bin", "encoding.txt"])
			expect((await previewFile(name)).content.kind).toBe("unavailable");
		await rename(path.join(cwd, "binary.bin"), path.join(cwd, "moved.bin"));
		await expect(previewFile("binary.bin")).rejects.toMatchObject({ code: "ENOENT" });
		await Promise.all([expect(previewFile("boundary.txt")).rejects.toMatchObject({ name: "AbortError" }), host.dispose()]);
	});
});
