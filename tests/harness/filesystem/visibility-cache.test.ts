import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { FileSystemRuntime } from "../../../src/harness/filesystem/runtime.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { deferredVoid } from "../../helpers/async.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { expectFsOk, overrideNativeFileSystem } from "./fixtures.ts";
import { createVisibilityPolicy } from "./policy-fixture.ts";
import { hasGit } from "./visibility-fixtures.ts";

const execFileAsync = promisify(execFile);
const workspace = useTempDir("o-pi-visibility-git-");

describe("工作区租约的 Git 可见性", () => {
	it("切换规则或修改 Git 配置和索引后，新租约看到最新结果", async () => {
		if (!(await hasGit())) return;
		const cwd = workspace.path;
		await execFileAsync("git", ["init"], { cwd });
		await writeFile(path.join(cwd, ".piignore"), "item.txt\n");
		await writeFile(path.join(cwd, ".gitignore"), "ITEM.txt\n");
		await writeFile(path.join(cwd, "ITEM.txt"), "text");
		const runtime = new FileSystemRuntime();
		async function ignored(piignore: boolean, gitignore: boolean) {
			const visibility = createVisibilityPolicy({ ignore: {
				builtinProfile: "none", piignore: { enabled: piignore }, gitignore: { enabled: gitignore, trackedFilesBypass: true },
			} });
			const lease = expectFsOk(await runtime.open({ cwd, policy: { visibility, blockedPaths: [] } }));
			try {
				const file = expectFsOk(await lease.filesystem.paths.resolveExisting("ITEM.txt", { expected: "file", followFinalSymlink: true }));
				return expectFsOk(await lease.filesystem.visibility.evaluate(file, "search")).ignored;
			} finally { lease.dispose(); }
		}
		try {
			await execFileAsync("git", ["config", "core.ignoreCase", "true"], { cwd });
			expect(await ignored(false, false)).toBe(false);
			expect(await ignored(true, false)).toBe(true);
			await execFileAsync("git", ["config", "core.ignoreCase", "false"], { cwd });
			expect(await ignored(true, false)).toBe(false);
			expect(await ignored(false, true)).toBe(true);
			await execFileAsync("git", ["add", "-f", "ITEM.txt"], { cwd });
			expect(await ignored(false, true)).toBe(false);
		} finally { runtime.dispose(); }
	});

	it("同时打开工作区时，取消一个调用不会中断另一个", async () => {
		if (!(await hasGit())) return;
		const cwd = workspace.path;
		await execFileAsync("git", ["init"], { cwd });
		const base = new NodeNativeFileSystem();
		const started = deferredVoid();
		const release = deferredVoid();
		const runtime = new FileSystemRuntime({ native: overrideNativeFileSystem({
			async lstat(file, context) {
				if (path.resolve(file) === path.join(cwd, ".git", "config")) {
					started.resolve();
					await release.promise;
				}
				return base.lstat(file, context);
			},
		}, base) });
		const controller = new AbortController();
		const options = { cwd, policy: { blockedPaths: [], visibility: createVisibilityPolicy() } };
		try {
			const active = runtime.open(options);
			const leaving = runtime.open({ ...options, context: { signal: controller.signal } });
			await started.promise;
			controller.abort();
			expect(await leaving).toMatchObject({ ok: false, error: { code: "aborted" } });
			release.resolve();
			expectFsOk(await active).dispose();
		} finally { release.resolve(); runtime.dispose(); }
	});
});
