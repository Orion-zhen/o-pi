import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import { MutationQueue } from "../../../../src/harness/workspace/filesystem/platform/node/mutation-queue.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";
import { lspOperations } from "../../../helpers/lsp.ts";
import { workspaceTools } from "./fixtures.ts";

const temp = useTempDir("o-pi-mutation-");
useTestConfigs();

// 在 write 等待诊断基线时制造真实的取消、排队和外部修改窗口。
async function pendingWrite(path: string) {
	const cwd = temp.path;
	const config = await fileConfig(cwd);
	const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	const baselines: string[] = [], commits: string[] = [];
	const host = new LocalFileTools(lspOperations({
		async beforeMutation({ filePath }) {
			baselines.push(filePath);
			started.resolve();
			await release.promise;
			return undefined;
		},
		async afterMutation({ filePath }) { commits.push(filePath); return undefined; },
	}));
	onTestFinished(() => { release.resolve(); host.dispose(); });
	const options = { cwd, config };
	const write = (content: string, signal?: AbortSignal) =>
		host.execute(["write", { path, content }], { ...options, ...(signal && { signal }) });
	const active = write("active");
	await started.promise;
	return { active, write, release: release.resolve, host, options, baselines, commits };
}

it("关闭宿主取消正在准备的写入和并发写入", async () => {
	const path = join(temp.path, "same.txt");
	await writeFile(path, "original");
	const { active, write, release, host } = await pendingWrite("same.txt");
	using queue = vi.spyOn(MutationQueue.prototype, "run");
	const waiting = write("waiting");
	await vi.waitUntil(() => queue.mock.calls.length === 1);
	host.dispose();
	release();
	for (const result of await Promise.all([active, waiting])) expect(result).toMatchObject({ error: { code: "OPERATION_ABORTED" } });
	expect(await readFile(path, "utf8")).toBe("original");
});

it("取消并发写入不阻塞后续写入", async () => {
	const { active, write, release } = await pendingWrite("queued.txt");
	using queue = vi.spyOn(MutationQueue.prototype, "run");
	const controller = new AbortController();
	const cancelled = write("cancelled", controller.signal);
	await vi.waitUntil(() => queue.mock.calls.length === 1);
	const later = write("later");
	await vi.waitUntil(() => queue.mock.calls.length === 2);
	controller.abort();
	try {
		expect(await cancelled).toMatchObject({ error: { code: "OPERATION_ABORTED" } });
	} finally { release(); }
	for (const result of await Promise.all([active, later])) expect(result).toMatchObject({ status: "written" });
	expect(await readFile(join(temp.path, "queued.txt"), "utf8")).toBe("later");
});

it.skipIf(process.platform === "win32")("提交前路径变成受保护的链接，并发写入都不能覆盖目标", async () => {
	const target = join(temp.path, "queued.txt"), protectedFile = join(temp.path, ".git", "config");
	await writeFile(target, "original");
	await mkdir(join(temp.path, ".git"));
	await writeFile(protectedFile, "protected");
	const link = join(temp.path, "replacement");
	await symlink(protectedFile, link);
	const { active, write, release } = await pendingWrite("queued.txt");
	using queue = vi.spyOn(MutationQueue.prototype, "run");
	const waiting = write("waiting");
	await vi.waitUntil(() => queue.mock.calls.length === 1);
	try { await rename(link, target); } finally { release(); }
	for (const result of await Promise.all([active, waiting])) expect(result).toMatchObject({ error: { code: "PROTECTED_PATH" } });
	expect(await readFile(protectedFile, "utf8")).toBe("protected");
});

it("准备写入时文件被外部改写，不覆盖新内容，也不留下临时文件", async () => {
	const file = join(temp.path, "stale.txt");
	await writeFile(file, "before");
	const { active, release } = await pendingWrite("stale.txt");
	try { await writeFile(file, "external"); } finally { release(); }
	expect(await active).toMatchObject({ error: { code: "STALE_READ" } });
	expect(await readFile(file, "utf8")).toBe("external");
	expect(await readdir(temp.path)).toEqual(["stale.txt"]);
});

it("父目录被替换后，即使路径和文件内容相同也不提交", async () => {
	const parent = join(temp.path, "parent"), file = join(parent, "file.txt");
	await mkdir(parent);
	await writeFile(file, "same");
	const { active, release } = await pendingWrite("parent/file.txt");
	try {
		await rename(parent, join(temp.path, "old"));
		await mkdir(parent);
		await writeFile(file, "same");
	} finally { release(); }
	expect(await active).toMatchObject({ error: { code: "STALE_READ" } });
	expect(await readFile(file, "utf8")).toBe("same");
});

it.skipIf(process.platform === "win32")("链接在提交前改指向内容相同的另一文件，不写入任一目标", async () => {
	const first = join(temp.path, "one.txt"), second = join(temp.path, "two.txt");
	const link = join(temp.path, "link.txt");
	await writeFile(first, "same");
	await writeFile(second, "same");
	await symlink(first, link);
	const { active, release } = await pendingWrite("link.txt");
	try {
		await rm(link);
		await symlink(second, link);
	} finally { release(); }
	expect(await active).toMatchObject({ error: { code: "STALE_READ" } });
	expect(await readFile(first, "utf8")).toBe("same");
	expect(await readFile(second, "utf8")).toBe("same");
});

it.skipIf(process.platform === "win32").each(["a.txt", "b.txt"])("排队期间链接从 A 改指内容相同的 B，编辑只采用 B 的观测和诊断，已读 %s", async observed => {
	const root = await realpath(temp.path);
	const a = join(root, "a.txt"), b = join(root, "b.txt"), link = join(root, "link.txt");
	await writeFile(a, "same");
	await writeFile(b, "same");
	await symlink(a, link);
	const { active, release, host, options, baselines, commits } = await pendingWrite("link.txt");
	await host.execute(["read", { path: observed }], options);
	using queue = vi.spyOn(MutationQueue.prototype, "run");
	const waiting = host.execute(["edit", { path: "link.txt", edits: [{ old: "same", new: "changed" }] }], options);
	try {
		await vi.waitUntil(() => queue.mock.calls.length === 1);
		await rm(link);
		await symlink(b, link);
	} finally { release(); }
	expect(await active).toMatchObject({ error: { code: "STALE_READ" } });
	const result = await waiting;
	expect(await readFile(a, "utf8")).toBe("same");
	if (observed === "a.txt") {
		expect(result).toMatchObject({ error: { code: "READ_REQUIRED" } });
		expect(await readFile(b, "utf8")).toBe("same");
		expect(baselines).toEqual([a]);
		expect(commits).toEqual([]);
	} else {
		expect(result).toMatchObject({ status: "applied" });
		expect(await readFile(b, "utf8")).toBe("changed");
		expect(baselines).toEqual([a, b]);
		expect(commits).toEqual([b]);
	}
});

it.skipIf(process.platform === "win32")("替换已有文件时保留文件权限", async () => {
	const file = join(temp.path, "mode.txt");
	await writeFile(file, "before");
	await chmod(file, 0o640);
	expect(await workspaceTools(temp.path)("write", { path: "mode.txt", content: "after" })).toMatchObject({ status: "written" });
	expect((await stat(file)).mode & 0o7777).toBe(0o640);
});
