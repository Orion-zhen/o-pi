import { homedir } from "node:os";
import path from "node:path";
import type { ConfigProject } from "../../../harness/workspace/config/loader.ts";
import type { PreviewSource } from "../../../harness/workspace/filesystem/contracts/native.ts";
import { checkDeletedWorkspacePath, resolveWorkspacePath } from "../../../harness/workspace/filesystem/kernel/workspace-path.ts";
import { directoryExists, NodeNativeFileSystem } from "../../../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import type { CompletionWorkspace } from "../../../harness/workspace/filesystem/services/path-completion.ts";
import { worktreeGit } from "../../../harness/workspace/git-worktree.ts";
import { findLspExecutable } from "../../../harness/workspace/lsp/executable.ts";
import { openPreviewFile } from "../../../harness/workspace/filesystem/platform/node/preview-file.ts";

export interface Worktree extends CompletionWorkspace {
	configProject: ConfigProject;
	executable(command: string): Promise<string | null>;
	isWorkspaceDirectory(signal: AbortSignal): Promise<boolean>;
	workspacePath(name: string): Promise<string>;
	checkDeletedPath(name: string, signal: AbortSignal): Promise<void>;
	worktreeGit(args: string[], signal: AbortSignal): ReturnType<typeof worktreeGit>;
	openPreview(name: string, signal: AbortSignal): Promise<PreviewSource | null>;
}

const native = new NodeNativeFileSystem();

export async function localWorkspacePath(root: string, name: string) {
	return resolveWorkspacePath(await native.realpath(root), name, path, target => native.realpath(target));
}

export function localWorktree(root: string): Worktree {
	const workspacePath = (name: string) => localWorkspacePath(root, name);
	return {
		root, native, paths: path, homeDirectory: homedir(), configProject: root, workspacePath,
		executable: command => findLspExecutable(command, root),
		isWorkspaceDirectory: signal => directoryExists(root, signal),
		async checkDeletedPath(name, signal) {
			const realpath = (target: string) => native.realpath(target, { signal });
			return checkDeletedWorkspacePath(await realpath(root), name, path, realpath);
		},
		worktreeGit: (args, signal) => worktreeGit(root, args, signal),
		openPreview: async (name, signal) => openPreviewFile(await workspacePath(name), signal),
	};
}
