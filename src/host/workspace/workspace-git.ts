import { posix } from "node:path";
import type { GitChange, GitStatus, WorkspaceGit } from "../../protocol/workspace.ts";
import type { Worktree } from "../../harness/workspace/worktree.ts";

export async function gitOutput(cwd: Worktree, args: string[], signal: AbortSignal): Promise<string> {
	const result = await cwd.worktreeGit(args, signal);
	if (result.code !== 0) throw new Error(result.output.trim() || `Git 退出码 ${result.code}`);
	return result.output;
}

export async function gitOutputIfRepository(cwd: Worktree, args: string[], signal: AbortSignal): Promise<string | null> {
	const result = await cwd.worktreeGit(args, signal);
	if (result.code === 128 && result.output.includes("not a git repository")) return null;
	if (result.code !== 0) throw new Error(result.output.trim());
	return result.output;
}

export async function readWorkspaceBranch(cwd: Worktree, signal: AbortSignal) {
	const branch = await cwd.worktreeGit(["symbolic-ref", "--quiet", "--short", "HEAD"], signal);
	if (branch.code === 0) return branch.output.trimEnd();
	if (branch.code === 1) return `detached ${(await gitOutput(cwd, ["rev-parse", "--short", "HEAD"], signal)).trimEnd()}`;
	throw new Error(branch.output.trim());
}

export async function readWorkspaceGit(cwd: Worktree, signal: AbortSignal): Promise<WorkspaceGit | null> {
	const prefix = await gitOutputIfRepository(cwd, ["rev-parse", "--show-prefix"], signal);
	if (prefix === null) return null;
	const [branch, output] = await Promise.all([
		readWorkspaceBranch(cwd, signal),
		gitOutput(cwd, ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--", "."], signal),
	]);
	const base = `/${prefix.trimEnd()}`;
	const relative = (name: string) => posix.relative(base, `/${name}`);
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
		const change: GitChange = { path: name, status };
		if (status !== "?" && status !== "U" && xy[0] !== " ") change.staged = xy[1] === " " ? "only" : "partial";
		if (original !== undefined) change.originalPath = relative(original);
		changes.push(change);
	}
	return { branch, changes, ignored };
}
