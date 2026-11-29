import { posix } from "node:path";
import { resolveNativeInputPath } from "../filesystem/kernel/access-policy.ts";
import type { NativeFileSystem } from "../filesystem/contracts/native.ts";

export type CompletionWorkspace = { root: string; homeDirectory: string; native: Pick<NativeFileSystem, "readdir"> };

export async function completeSshPaths(workspace: CompletionWorkspace, prefix: string, canInsert: (path: string) => boolean, signal?: AbortSignal) {
	const slash = prefix.lastIndexOf("/") + 1;
	const directory = prefix.slice(0, slash), query = prefix.slice(slash).toLowerCase();
	const target = resolveNativeInputPath(workspace.root, directory || ".", workspace.homeDirectory, posix);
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
