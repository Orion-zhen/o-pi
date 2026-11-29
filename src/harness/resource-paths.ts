import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { NativeFileSystem } from "./filesystem/contracts/native.ts";
import { isNativeError } from "./filesystem/kernel/native-error.ts";

/** 从 cwd 向上收集目录；位于 Git 仓库内时止于仓库根。 */
export function collectAncestorDirs(startDir: string, ...segments: string[]): string[] {
	const dirs: string[] = [];
	for (let current = path.resolve(startDir); ; current = path.dirname(current)) {
		dirs.push(path.join(current, ...segments));
		if (existsSync(path.join(current, ".git")) || path.dirname(current) === current) return dirs;
	}
}

function missingResource(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
}

/** SSH 技能和模板都止于最近的 Git 根。非 Git 目录只向上发现模板。 */
export async function remoteResourceDirs(root: string, fs: NativeFileSystem, paths = path.posix) {
	const ancestors = [root];
	let dir = root;
	let inRepo = false;
	while (true) {
		if (await fs.lstat(paths.join(dir, ".git")).catch(missingResource)) { inRepo = true; break; }
		const parent = paths.dirname(dir);
		if (parent === dir) break;
		ancestors.push(parent);
		dir = parent;
	}
	return {
		skills: (inRepo ? ancestors : [root]).flatMap(dir => [paths.join(dir, ".pi/skills"), paths.join(dir, ".agents/skills")]),
		prompts: [paths.join(root, ".pi/prompts"), ...ancestors.map(dir => paths.join(dir, ".agents/prompts"))],
	};
}

export async function findAncestorDirectory(cwd: string, directory: string, fs: NativeFileSystem, paths: typeof path.posix): Promise<string | undefined> {
	for (let dir = paths.resolve(cwd); ; dir = paths.dirname(dir)) {
		const candidate = paths.join(dir, directory);
		try {
			if ((await fs.stat(candidate)).kind === "directory") return candidate;
		} catch (error) {
			if (!isNativeError(error, "not-found") && !isNativeError(error, "not-directory")) throw error;
		}
		if (paths.dirname(dir) === dir) return;
	}
}

export const projectAgentsDir = ".pi/agents";

export async function remoteFileToolsConfigPath(cwd: string, fs: NativeFileSystem, paths = path.posix) {
	for (let dir = cwd; ; dir = paths.dirname(dir)) {
		if (await fs.stat(paths.join(dir, ".pi")).catch(missingResource)) return paths.join(dir, ".pi/configs/file-tools.jsonc");
		if (paths.dirname(dir) === dir) return;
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
