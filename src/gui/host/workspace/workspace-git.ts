import { worktreeGit } from "../../../harness/worktree-git.ts";
import type { Worktree } from "./workspace-path.ts";
import path from "node:path";
import { realpath } from "node:fs/promises";
import type { GitChange, GitStatus, WorkspaceGit } from "../../shared/workspace.ts";

function runGit(cwd: Worktree, args: string[], signal: AbortSignal) {
	return "host" in cwd ? cwd.worktreeGit(args, signal) : worktreeGit(cwd.root, args, signal);
}
export async function gitOutput(cwd: Worktree, args: string[], signal: AbortSignal): Promise<string> {
	const result = await runGit(cwd, args, signal);
	if (result.code !== 0) throw new Error(result.stderr.trim() || `Git 退出码 ${result.code}`);
	return result.stdout;
}

export async function gitRoot(cwd: Worktree, signal: AbortSignal): Promise<string | null> {
	const result = await runGit(cwd, ["rev-parse", "--show-toplevel"], signal);
	if (result.code === 128 && result.stderr.includes("not a git repository")) return null;
	if (result.code !== 0) throw new Error(result.stderr.trim());
	return result.stdout.trimEnd();
}

export async function readWorkspaceGit(cwd: Worktree, signal: AbortSignal): Promise<WorkspaceGit | null> {
	const directory = "host" in cwd ? cwd.root : await realpath(cwd.root);
	const paths = "host" in cwd ? path.posix : path;
	const root = await gitRoot(cwd, signal);
	if (!root) return null;
	const [branch, output] = await Promise.all([
		runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal),
		gitOutput(cwd, ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--", "."], signal),
	]);
	if (branch.code !== 0 && branch.code !== 1) throw new Error(branch.stderr.trim());
	const label = branch.code === 0 ? branch.stdout.trimEnd()
		: `detached ${ (await gitOutput(cwd, ["rev-parse", "--short", "HEAD"], signal)).trimEnd() }`;
	const relative = (name: string) => paths.relative(directory, paths.resolve(root, name)).split(paths.sep).join("/").replace(/\/$/, "");
	const changes: GitChange[] = [];
	const ignored: string[] = [];
	const records = output.split("\0");
	for (let index = 0; index < records.length; index++) {
		const record = records[index];
		if (!record) continue;
		const xy = record.slice(0, 2);
		const name = relative(record.slice(3));
		const original = /[RC]/.test(xy) ? records[++index] : undefined;
		if (name === ".." || name.startsWith("../")) continue;
		if (xy === "!!") { ignored.push(name); continue; }
		let status: GitStatus;
		if (xy.includes("U") || xy === "AA" || xy === "DD") status = "U";
		else if (xy === "??") status = "?";
		else if (xy.includes("R")) status = "R";
		else if (xy.includes("C")) status = "C";
		else if (xy.includes("D")) status = "D";
		else if (xy.includes("A")) status = "A";
		else status = "M";
		changes.push({ path: name, status, ...(original === undefined ? {} : { originalPath: relative(original) }) });
	}
	return { branch: label, changes, ignored };
}
