import type path from "node:path";
import { relativePathWithin } from "./access-policy.ts";
import { isNativeError } from "./native-error.ts";

type Paths = typeof path.posix;
type Realpath = (target: string) => Promise<string>;

function requireInside(root: string, target: string, paths: Paths) {
	if (relativePathWithin(root, target, paths) === undefined) throw new Error("文件路径超出当前工作区。");
	return target;
}

function workspaceTarget(root: string, name: string, paths: Paths) {
	if (paths.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
	return requireInside(root, paths.resolve(root, name), paths);
}

export async function resolveWorkspacePath(root: string, name: string, paths: Paths, realpath: Realpath) {
	const target = workspaceTarget(root, name, paths);
	return requireInside(root, await realpath(target), paths);
}

export async function checkDeletedWorkspacePath(root: string, name: string, paths: Paths, realpath: Realpath) {
	let target = workspaceTarget(root, name, paths);
	for (;;) {
		try {
			requireInside(root, await realpath(target), paths);
			return;
		} catch (error) {
			if (target === root || !isNativeError(error, "not-found")) throw error;
		}
		target = paths.dirname(target);
	}
}
