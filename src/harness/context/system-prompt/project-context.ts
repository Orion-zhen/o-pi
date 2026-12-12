import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { getPathComparisonKey } from "../../platform/storage/agent-paths.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { readProjectResourceText, type ProjectText } from "../../workspace/resources/text.ts";
import { ancestorDirectories } from "../../workspace/resources/paths.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

export const contextNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export function projectInstructionDirs(root: string) {
	return [...ancestorDirectories(root)].reverse();
}

export async function directoryInstruction(dir: string, names = contextNames, seen?: Set<string>) {
	for (const name of names) {
		const file = path.join(dir, name);
		try {
			const target = await realpath(file);
			if (!(await stat(target)).isFile()) continue;
			const key = getPathComparisonKey(target);
			if (seen?.has(key)) return;
			const content = await readProjectResourceText(target);
			seen?.add(key);
			return { path: file, content };
		} catch (error) { if (!isNativeError(error, "not-found")) throw error; }
	}
}

export interface PromptFileSelection { system: boolean; append: boolean }

export async function* workspacePromptFiles(root: string, inputs: PromptFileSelection) {
	const seen = new Set<string>();
	for (const dir of projectInstructionDirs(root)) {
		const file = await directoryInstruction(dir, contextNames, seen);
		if (file) yield file;
	}
	for (const [enabled, name] of [[inputs.system, "SYSTEM.md"], [inputs.append, "APPEND_SYSTEM.md"]] as const) {
		if (!enabled) continue;
		const file = await directoryInstruction(path.join(root, ".pi"), [name]);
		if (file) yield file;
	}
}

export function formatInstruction({ path, content }: ProjectText, cwd: string, platform: NodeJS.Platform): string {
	const file = platform === "win32" ? path.replaceAll("\\", "/") : path;
	const root = platform === "win32" ? cwd.replaceAll("\\", "/") : cwd;
	const prefix = root.endsWith("/") ? root : `${root}/`;
	const relative = file.startsWith(prefix) ? file.slice(prefix.length) : file;
	return `<file path="${escapeXml(relative)}">\n${normalizeLineEndings(content).trim()}\n</file>`;
}
