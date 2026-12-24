import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { indexWorkspaceGit } from "../../../../../src/client/workspace/git.ts";
import { workspaceTreeRows } from "../../../../../src/client/workspace/workspace-tree-rows.ts";
import { listWorkspaceFiles } from "../../../../../src/host/workspace/workspace-files.ts";
import { readWorkspaceGit } from "../../../../../src/host/workspace/workspace-git.ts";
import { localWorktree } from "../../../../../src/harness/workspace/worktree.ts";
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
	for (const name of ["node_modules/pkg", "node_modules-other"]) {
		await mkdir(path.join(cwd, name), { recursive: true });
		await writeFile(path.join(cwd, name, "index.js"), "export {};\n");
	}
	const index = indexWorkspaceGit(await readWorkspaceGit(tree, signal));
	const expanded = ["src", "src/new", "node_modules", "node_modules/pkg", "node_modules-other"];
	const directories = Object.fromEntries(await Promise.all(["", ...expanded].map(async path =>
		[path, { state: "ready", value: await listWorkspaceFiles(tree, path) }] as const)));
	const rows = workspaceTreeRows(directories, new Set(["docs", ...expanded]), index);
	expect(rows.filter(row => row.depth === 0).map(row => row.key)).toEqual(["docs", "node_modules", "node_modules-other", "src", ".gitignore", "old name.txt"]);
	expect(rows.find((row) => row.key === "docs/deleted.md")).toMatchObject({ kind: "entry", depth: 1, entry: { virtual: true }, state: { change: { status: "D" } } });
	expect(rows.find((row) => row.key === "src")).toMatchObject({ state: { descendants: 2 } });
	expect(rows.find((row) => row.key === "src/new/deep.ts")).toMatchObject({ depth: 2, state: { change: { status: "?" } } });
	expect(rows.find((row) => row.key === "node_modules/pkg/index.js")).toMatchObject({ state: { ignored: true } });
	expect(rows.find((row) => row.key === "node_modules-other/index.js")).toMatchObject({ state: { ignored: false } });
	expect(workspaceTreeRows(directories, new Set(["src/new"]), index).some((row) => row.key.startsWith("src/"))).toBe(false);
});
