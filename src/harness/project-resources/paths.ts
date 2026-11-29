import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { lstat, stat } from "node:fs/promises";
import { isNativeError } from "../filesystem/kernel/native-error.ts";

/** 从工作目录到文件系统根，按就近顺序遍历。 */
export function* ancestorDirectories(cwd: string) {
	for (let dir = path.resolve(cwd);;) {
		yield dir;
		const parent = path.dirname(dir);
		if (parent === dir) return;
		dir = parent;
	}
}

/** 从 cwd 向上收集目录；位于 Git 仓库内时止于仓库根。 */
export function collectAncestorDirs(startDir: string, ...segments: string[]): string[] {
	const dirs: string[] = [];
	for (const current of ancestorDirectories(startDir)) {
		dirs.push(path.join(current, ...segments));
		if (existsSync(path.join(current, ".git"))) break;
	}
	return dirs;
}

function missingResource(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
}

/** SSH 技能和模板都止于最近的 Git 根。非 Git 目录只向上发现模板。 */
export async function remoteResourceDirs(root: string) {
	const ancestors: string[] = [];
	let inRepo = false;
	for (const dir of ancestorDirectories(root)) {
		ancestors.push(dir);
		if (await lstat(path.join(dir, ".git")).catch(missingResource)) { inRepo = true; break; }
	}
	return {
		skills: (inRepo ? ancestors : [root]).flatMap(dir => [path.join(dir, ".pi/skills"), path.join(dir, ".agents/skills")]),
		prompts: [path.join(root, ".pi/prompts"), ...ancestors.map(dir => path.join(dir, ".agents/prompts"))],
	};
}

export async function findAncestorDirectory(cwd: string, directory: string): Promise<string | undefined> {
	for (const dir of ancestorDirectories(cwd)) {
		const candidate = path.join(dir, directory);
		try {
			if ((await stat(candidate)).isDirectory()) return candidate;
		} catch (error) {
			if (!isNativeError(error, "not-found") && !isNativeError(error, "not-directory")) throw error;
		}
	}
}

export const projectAgentsDir = ".pi/agents";

export async function remoteFileToolsConfigPath(cwd: string) {
	for (const dir of ancestorDirectories(cwd)) {
		if (await stat(path.join(dir, ".pi")).catch(missingResource)) return path.join(dir, ".pi/configs/file-tools.jsonc");
	}
}

export function safeRealpath(filePath: string): string | undefined {
	try {
		return realpathSync(filePath);
	} catch {
		return undefined;
	}
}
