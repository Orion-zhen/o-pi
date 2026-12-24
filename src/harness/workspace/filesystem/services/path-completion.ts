import type path from "node:path";
import { resolveNativeInputPath } from "../kernel/access-policy.ts";
import type { NodeNativeFileSystem } from "../platform/node/native-filesystem.ts";

export interface CompletionWorkspace {
	root: string;
	homeDirectory: string;
	paths: typeof path.posix;
	native: Pick<NodeNativeFileSystem, "readdir">;
}

export async function completeWorkspacePaths(workspace: CompletionWorkspace, prefix: string, canInsert: (path: string) => boolean, signal?: AbortSignal) {
	const { paths } = workspace;
	const slash = Math.max(prefix.lastIndexOf("/"), prefix.lastIndexOf(paths.sep)) + 1;
	const directory = prefix.slice(0, slash), query = prefix.slice(slash).toLowerCase();
	const target = resolveNativeInputPath(workspace.root, directory, workspace.homeDirectory, paths);
	const entries = await workspace.native.readdir(target, signal && { signal });
	return entries
		.filter(({ name }) => name !== ".git" && !/\p{Cc}/u.test(name) && name.toLowerCase().includes(query) && canInsert(directory + name))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, 40)
		.map(({ name, kind }) => {
			const label = name + (kind === "directory" ? "/" : "");
			return { label, value: directory + label };
		});
}
