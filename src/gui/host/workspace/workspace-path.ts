import { NodeNativeFileSystem } from "../../../harness/filesystem/platform/node/native-filesystem.ts";
import { relativePathWithin } from "../../../harness/filesystem/kernel/access-policy.ts";
import path from "node:path";
import type { SshWorkspace } from "../../../harness/ssh/workspace.ts";

const native = new NodeNativeFileSystem();
export const localWorktree = (root: string) => ({ root, native });
export type Worktree = ReturnType<typeof localWorktree> | SshWorkspace;
export function missingFile(error: unknown) {
	return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "not-found");
}

export async function workspacePath(workspace: Worktree, name: string, missing = false): Promise<string> {
	const paths = "host" in workspace ? path.posix : path;
	if (paths.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
	const root = "host" in workspace ? workspace.root : await workspace.native.realpath(workspace.root);
	const inside = (target: string) => {
		if (relativePathWithin(root, target, paths) === undefined) throw new Error("文件路径超出当前工作区。");
	};
	const target = paths.resolve(root, name);
	inside(target);
	let existing = target;
	for (;;) {
		try {
			const resolved = await workspace.native.realpath(existing);
			inside(resolved);
			return paths.resolve(resolved, paths.relative(existing, target));
		} catch (error) {
			if (!missing || existing === root || !missingFile(error)) throw error;
			existing = paths.dirname(existing);
		}
	}
}
