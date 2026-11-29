import os from "node:os";
import path from "node:path";

export const isSystemTemporaryDescendant = temporaryPathChecker(os.tmpdir());

export const localApprovalPaths = { pathApi: path, get homeDirectory() { return os.homedir(); }, isTemporaryPath: isSystemTemporaryDescendant };

export function remoteApprovalPaths({ homeDirectory, temporaryDirectory }: { homeDirectory: string; temporaryDirectory: string }) {
	return { pathApi: path.posix, bash: true, mayReadBashrc: false, homeDirectory, isTemporaryPath: temporaryPathChecker(temporaryDirectory, path.posix) };
}

export function rulePath(nativePath: string, paths = path): string {
	return paths.sep === "\\" ? nativePath.replaceAll("\\", "/") : nativePath;
}

export function normalizeTargetPath(filePath: string, cwd: string, paths = path): string {
	return rulePath(paths.resolve(cwd, filePath), paths);
}

/** Windows Bash 的单根路径可能挂载在任意位置，不能用当前盘符补全。 */
export function isUnmappedBashPath(value: string, paths = path): boolean {
	if (paths.sep !== "\\") return false;
	const normalized = value.replaceAll("\\", "/");
	if (normalized.startsWith("/")) return !/^\/\/[^/?.][^/]*\/[^/]+(?:\/|$)/u.test(normalized);
	return /^[a-z]:(?!\/)/iu.test(normalized);
}

function temporaryPathChecker(value: string, paths = path): (filePath: string) => boolean {
	if (!paths.isAbsolute(value) || isUnmappedBashPath(value, paths)) return () => false;
	const root = paths.resolve(value);
	if (paths.dirname(root) === root) return () => false;
	return filePath => {
		if (!paths.isAbsolute(filePath)) return false;
		const relative = paths.relative(root, filePath);
		return relative !== "" && relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
	};
}
