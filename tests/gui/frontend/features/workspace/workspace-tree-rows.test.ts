import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { fileGitState, indexWorkspaceGit } from "../../../../../src/gui/frontend/features/workspace/git.ts";
import { workspaceTreeRows } from "../../../../../src/gui/frontend/features/workspace/workspace-tree-rows.ts";
import { listWorkspaceFiles } from "../../../../../src/harness/runtime/host/workspace/workspace-files.ts";
import { readWorkspaceGit } from "../../../../../src/harness/runtime/host/workspace/workspace-git.ts";
import { localWorktree } from "../../../../../src/harness/runtime/host/workspace/worktree.ts";
import { createWorkspaceRepository } from "../../../../helpers/git.ts";
import { useTempDir } from "../../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-workspace-tree-");

it("文件树索引保留删除目录、祖先计数和忽略状态，只展开可见分支", async () => {
	const cwd = temp.path;
	const tree = localWorktree(cwd);
	const signal = new AbortController().signal;
	await createWorkspaceRepository(cwd);
	await rm(path.join(cwd, "docs"), { recursive: true });
	await mkdir(path.join(cwd, "src/new"));
	await writeFile(path.join(cwd, "src/new/deep.ts"), "new\n");
	await writeFile(path.join(cwd, "src/修改.ts"), "changed\n");
	await mkdir(path.join(cwd, "node_modules/pkg"), { recursive: true });
	await writeFile(path.join(cwd, "node_modules/pkg/index.js"), "ignored\n");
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
