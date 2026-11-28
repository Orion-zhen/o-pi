import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

/** 从 cwd 向上收集目录；位于 Git 仓库内时止于仓库根。 */
export function collectAncestorDirs(startDir: string, ...segments: string[]): string[] {
	const dirs: string[] = [];
	for (let current = path.resolve(startDir); ; current = path.dirname(current)) {
		dirs.push(path.join(current, ...segments));
		if (existsSync(path.join(current, ".git")) || path.dirname(current) === current) return dirs;
	}
}

export function safeRealpath(filePath: string): string | undefined {
	try {
		return realpathSync(filePath);
	} catch {
		return undefined;
	}
}

export function uniqueResolvedPaths(paths: string[]): string[] {
	const seen = new Set<string>();
	return paths.filter((item) => {
		const resolved = path.resolve(item);
		if (seen.has(resolved)) return false;
		seen.add(resolved);
		return true;
	});
}
