import { findLspExecutable } from "../../../harness/lsp/executable.ts";
import path from "node:path";
import { homedir } from "node:os";
import { NodeNativeFileSystem } from "../../../harness/filesystem/platform/node/native-filesystem.ts";
import { isNativeError } from "../../../harness/filesystem/kernel/native-error.ts";
import { relativePathWithin } from "../../../harness/filesystem/kernel/access-policy.ts";
import type { SshWorkspace } from "../../../harness/ssh/workspace.ts";

const native = new NodeNativeFileSystem();

export function localWorktree(root: string) {
	return { root, native, paths: path, homeDirectory: homedir(), configProject: root, executable: (command: string) => findLspExecutable(command, root) };
}

export type Worktree = ReturnType<typeof localWorktree> | SshWorkspace;

export function canonicalRoot(tree: Worktree) {
	return "host" in tree ? tree.root : tree.native.realpath(tree.root);
}

export async function workspaceExists(tree: Worktree, signal?: AbortSignal) {
	try {
		if ("host" in tree) return await tree.isWorkspaceDirectory(signal);
		return (await tree.native.stat(tree.root, signal && { signal })).kind === "directory";
	} catch (error) {
		if (!isNativeError(error, "not-found") && !isNativeError(error, "not-directory")) throw error;
		return false;
	}
}

async function workspaceTarget(tree: Worktree, name: string) {
	const { paths } = tree;
	if (paths.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
	const root = await canonicalRoot(tree);
	const inside = (target: string) => {
		if (relativePathWithin(root, target, paths) === undefined) throw new Error("文件路径超出当前工作区。");
		return target;
	};
	return { root, target: inside(paths.resolve(root, name)), inside };
}

export async function workspacePath(tree: Worktree, name: string): Promise<string> {
	const { target, inside } = await workspaceTarget(tree, name);
	return inside(await tree.native.realpath(target));
}

export async function checkDeletedWorkspacePath(tree: Worktree, name: string, signal: AbortSignal): Promise<void> {
	const { root, target, inside } = await workspaceTarget(tree, name);
	for (let existing = target; ; existing = tree.paths.dirname(existing)) {
		try {
			inside(await tree.native.realpath(existing, { signal }));
			return;
		} catch (error) {
			if (existing === root || !isNativeError(error, "not-found")) throw error;
		}
	}
}
