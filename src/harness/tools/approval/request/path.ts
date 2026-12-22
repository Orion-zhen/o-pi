import type { WorkspaceSite } from "../../../workspace/site.ts";
import path from "node:path";

type ApprovalSite = Pick<WorkspaceSite, "homeDirectory" | "temporaryDirectory" | "canonicalTemporaryDirectory" | "paths">;

export function workspaceApprovalPaths(site: ApprovalSite) {
	return { pathApi: site.paths, get homeDirectory() { return site.homeDirectory; }, isTemporaryPath: temporaryPathChecker(site) };
}

export type ApprovalPaths = ReturnType<typeof workspaceApprovalPaths>;

export function rulePath(nativePath: string, paths = path): string {
	return paths.sep === "\\" ? nativePath.replaceAll("\\", "/") : nativePath;
}

export function normalizeTargetPath(filePath: string, cwd: string, paths = path): string {
	return rulePath(paths.resolve(cwd, filePath), paths);
}

/** Windows Bash 的单根路径可能挂载在任意位置，不能用当前盘符补全。 */
export function isUnmappedBashPath(value: string, paths: typeof path): boolean {
	if (paths.sep !== "\\") return false;
	const normalized = value.replaceAll("\\", "/");
	if (normalized.startsWith("/")) return !/^\/\/[^/?.][^/]*\/[^/]+(?:\/|$)/u.test(normalized);
	return /^[a-z]:(?!\/)/iu.test(normalized);
}

function temporaryPathChecker({ temporaryDirectory, canonicalTemporaryDirectory, paths }: ApprovalSite): (filePath: string) => boolean {
	const roots: string[] = [];
	for (const value of [temporaryDirectory, canonicalTemporaryDirectory]) {
		if (value === undefined) continue;
		if (!paths.isAbsolute(value) || isUnmappedBashPath(value, paths)) return () => false;
		const root = paths.resolve(value);
		if (paths.dirname(root) === root) return () => false;
		roots.push(root);
	}
	return filePath => {
		if (!paths.isAbsolute(filePath)) return false;
		let inside = false;
		for (const root of roots) {
			const relative = paths.relative(root, filePath);
			if (relative === "") return false;
			if (relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)) inside = true;
		}
		return inside;
	};
}
