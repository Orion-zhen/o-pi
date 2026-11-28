import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";

import { createWorkspaceNamespace } from "../../../src/harness/filesystem/kernel/namespace.ts";
import { GitTrackedFilesLoader } from "../../../src/harness/filesystem/services/visibility/git-tracked-files.ts";
import { createVisibilityPolicy } from "./policy-fixture.ts";
import { WorkspaceVisibilityService } from "../../../src/harness/filesystem/services/visibility/service.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { expectFsOk } from "./fixtures.ts";
import { controlledGitNative, hasGit, nextImmediate } from "./visibility-fixtures.ts";

const execFileAsync = promisify(execFile);
const workspaceTemp = useTempDir("o-pi-visibility-git-");
let workspace: string;

beforeEach(() => {
	workspace = workspaceTemp.path;
});

describe("visibility Git shared state", () => {
	it("索引和 Git 配置变化后重新加载状态，不依赖公开可见性指纹", async () => {
		if (!(await hasGit())) return;
		await execFileAsync("git", ["init"], { cwd: workspace });
		await writeFile(path.join(workspace, "tracked.txt"), "tracked");
		const loader = new GitTrackedFilesLoader(new NodeNativeFileSystem(), path);
		try {
			expect((await loader.load(workspace)).paths.has("tracked.txt")).toBe(false);
			await execFileAsync("git", ["add", "tracked.txt"], { cwd: workspace });
			expect((await loader.load(workspace)).paths.has("tracked.txt")).toBe(true);
			for (const value of ["true", "false"]) {
				await execFileAsync("git", ["config", "core.ignoreCase", value], { cwd: workspace });
				expect((await loader.load(workspace)).ignoreCase).toBe(value === "true");
			}
		} finally {
			loader.clear();
		}
	});

	it("分离 consumer 取消并由 clear 终止 pending owner", async () => {
		if (!(await hasGit())) return;
		await execFileAsync("git", ["init"], { cwd: workspace });
		const shared = controlledGitNative(workspace);
		const loader = new GitTrackedFilesLoader(shared.native, path);
		const firstController = new AbortController();
		const secondController = new AbortController();
		const first = loader.load(workspace, firstController.signal);
		const second = loader.load(workspace, secondController.signal);
		await shared.started.promise;
		await shared.secondMarker.promise;
		await nextImmediate();
		try {
			firstController.abort("first left");
			await expect(first).rejects.toMatchObject({ code: "aborted" });
			expect(shared.ownerAborts()).toBe(0);
			shared.release.resolve();
			await expect(second).resolves.toMatchObject({ paths: expect.any(Set) });
		} finally {
			shared.release.resolve();
			loader.clear();
		}

		const cleared = controlledGitNative(workspace);
		const clearedLoader = new GitTrackedFilesLoader(cleared.native, path);
		const pending = clearedLoader.load(workspace);
		await cleared.started.promise;
		clearedLoader.clear();
		await expect(pending).rejects.toMatchObject({ code: "aborted" });
		await cleared.ownerAborted.promise;
		expect(cleared.ownerAborts()).toBe(1);
		cleared.release.resolve();
	});

	it("WorkspaceVisibilityService.dispose 清理 pending Git I/O", async () => {
		if (!(await hasGit())) return;
		await execFileAsync("git", ["init"], { cwd: workspace });
		const controlled = controlledGitNative(workspace);
		const namespace = expectFsOk(await createWorkspaceNamespace({
			workspaceRoot: workspace, pathApi: path, homeDirectory: homedir(),
			blockedPaths: [],
			native: controlled.native,
		}));
		const service = new WorkspaceVisibilityService(controlled.native, process.platform, path);
		const pending = service.createOperations(
			path.resolve(workspace),
			createVisibilityPolicy({ ignore: { builtinProfile: "none" } }),
			namespace,
			{ signal: new AbortController().signal },
		);
		await controlled.started.promise;
		service.dispose();
		await expect(pending).rejects.toMatchObject({ code: "aborted" });
		await controlled.ownerAborted.promise;
		expect(controlled.ownerAborts()).toBe(1);
		controlled.release.resolve();
	});
});
