import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import type { BuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { readProjectResourceText } from "../project-resources/text.ts";
import { ancestorDirectories } from "../project-resources/paths.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

const contextNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export async function directoryInstruction(dir: string) {
	for (const name of contextNames) {
		const file = path.join(dir, name);
		try {
			const target = await realpath(file);
			if ((await stat(target)).isFile()) return { path: file, content: await readProjectResourceText(target) };
		} catch (error) { if (!isNativeError(error, "not-found")) throw error; }
	}
}

export async function* loadWorkspaceInstructions(root: string) {
	for (const dir of [...ancestorDirectories(root)].reverse()) {
		const file = await directoryInstruction(dir);
		if (file) yield file;
	}
}

export function formatProjectContext(files: NonNullable<BuildSystemPromptOptions["contextFiles"]>, cwd: string, platform: NodeJS.Platform): string {
	return files.map(({ path, content }) => {
		const file = platform === "win32" ? path.replaceAll("\\", "/") : path;
		const relative = file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file;
		return `<file path="${escapeXml(relative)}">\n${normalizeLineEndings(content).trim()}\n</file>`;
	}).join("\n\n");
}
