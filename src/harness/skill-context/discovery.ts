import { statSync } from "node:fs";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { collectAncestorDirs } from "../project-resources/paths.ts";

/** 补充 Pi 未覆盖的祖先 .pi/skills；cwd 自身仍由 Pi 原生发现。 */
export function discoverAncestorPiSkillPaths(cwd: string): string[] {
	const [, ...ancestorPaths] = collectAncestorDirs(cwd, CONFIG_DIR_NAME, "skills");
	return ancestorPaths.filter(isDirectory);
}

function isDirectory(candidate: string): boolean {
	try {
		return statSync(candidate).isDirectory();
	} catch (error) {
		if (isNativeError(error, "not-found") || isNativeError(error, "not-directory")) return false;
		throw error;
	}
}
