import { homedir } from "node:os";
import path from "node:path";
import type { ConfigProject } from "../../../harness/workspace/config/loader.ts";
import type { PreviewSource } from "../../../harness/workspace/filesystem/contracts/native.ts";
import { relativePathWithin } from "../../../harness/workspace/filesystem/kernel/access-policy.ts";
import { checkDeletedWorkspacePath, resolveWorkspacePath } from "../../../harness/workspace/filesystem/kernel/workspace-path.ts";
import { NodeNativeFileSystem } from "../../../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import type { CompletionWorkspace } from "../../../harness/workspace/filesystem/services/path-completion.ts";
import { worktreeGit } from "../../../harness/workspace/git-worktree.ts";
import { findLspExecutable } from "../../../harness/workspace/lsp/executable.ts";
import { openPreviewFile } from "../../../harness/workspace/filesystem/platform/node/preview-file.ts";

export interface Worktree extends CompletionWorkspace {
	configProject: ConfigProject;
	executable(command: string): Promise<string | null>;
	workspacePath(name: string): Promise<string>;
	checkDeletedPath(name: string, signal: AbortSignal): Promise<void>;
	worktreeGit(args: string[], signal: AbortSignal): ReturnType<typeof worktreeGit>;
	openPreview(name: string, signal: AbortSignal): Promise<{ source: PreviewSource | null; external: boolean }>;
}

const native = new NodeNativeFileSystem();

export function localFilePath(root: string, name: string) {
	return native.realpath(path.resolve(root, name));
}

export function localWorktree(root: string): Worktree {
	return {
		root, native, paths: path, homeDirectory: homedir(), configProject: root,
		async workspacePath(name) {
			return resolveWorkspacePath(await native.realpath(root), name, path, target => native.realpath(target));
		},
		executable: command => findLspExecutable(command, root),
		async checkDeletedPath(name, signal) {
			const realpath = (target: string) => native.realpath(target, { signal });
			return checkDeletedWorkspacePath(await realpath(root), name, path, realpath);
		},
		worktreeGit: (args, signal) => worktreeGit(root, args, signal),
		async openPreview(name, signal) {
			const file = await localFilePath(root, name);
			const external = relativePathWithin(await native.realpath(root), file, path) === undefined;
			return { source: await openPreviewFile(file, signal), external };
		},
	};
}
