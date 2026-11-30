import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { readProjectResourceText, type ProjectText } from "../project-resources/text.ts";
import { ancestorDirectories } from "../project-resources/paths.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

const contextNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export async function directoryInstruction(dir: string, names = contextNames) {
	for (const name of names) {
		const file = path.join(dir, name);
		try {
			const target = await realpath(file);
			if ((await stat(target)).isFile()) return { path: file, content: await readProjectResourceText(target) };
		} catch (error) { if (!isNativeError(error, "not-found")) throw error; }
	}
}

export interface PromptFileSelection { context: boolean; system: boolean; append: boolean }

export async function* workspacePromptFiles(root: string, inputs: PromptFileSelection) {
	if (inputs.context) {
		for (const dir of [...ancestorDirectories(root)].reverse()) {
			const file = await directoryInstruction(dir);
			if (file) yield file;
		}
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
