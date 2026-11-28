import path from "node:path";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import type { BuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { readProjectResourceText } from "../prompt-resources/project-text.ts";
import { escapeXml, normalizeLineEndings } from "./render.ts";

const contextNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

const fs = new NodeNativeFileSystem();

export async function directoryInstruction(dir: string) {
	for (const name of contextNames) {
		const file = path.join(dir, name);
		try {
			const target = await fs.realpath(file);
			if ((await fs.stat(target)).kind === "file") return { path: file, content: await readProjectResourceText(fs, target) };
		} catch (error) { if (!isNativeError(error, "not-found")) throw error; }
	}
}

export async function loadWorkspaceInstructions(root: string) {
	const files: { path: string; content: string }[] = [];
	for (let dir = root; ; dir = path.dirname(dir)) {
		const file = await directoryInstruction(dir);
		if (file) files.unshift(file);
		if (path.dirname(dir) === dir) return files;
	}
}

export function formatProjectContext(files: NonNullable<BuildSystemPromptOptions["contextFiles"]>, cwd: string, platform: NodeJS.Platform): string {
	return files.map(({ path, content }) => {
		const file = platform === "win32" ? path.replaceAll("\\", "/") : path;
		const relative = file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file;
		return `<file path="${escapeXml(relative)}">\n${normalizeLineEndings(content).trim()}\n</file>`;
	}).join("\n\n");
}
