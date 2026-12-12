import { readdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { relativePathWithin } from "../../workspace/filesystem/kernel/access-policy.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { collectAncestorDirs, projectResourceDirs, safeRealpath } from "../../workspace/resources/paths.ts";
import { readProjectResourceText, type ProjectText } from "../../workspace/resources/text.ts";

export function userPromptPaths(): string[] {
	const dir = path.join(os.homedir(), ".agents", "prompts");
	return templateEntries(dir).map(entry => path.join(dir, entry.name));
}

export function projectPromptPaths(cwd: string): string[] {
	const userDir = path.join(os.homedir(), ".agents", "prompts");
	return collectAncestorDirs(cwd, ".agents", "prompts").filter(dir => dir !== userDir)
		.flatMap(dir => projectFiles(dir).map(file => file.path));
}

function validTemplateName(name: string, windows: boolean): boolean {
	return name.endsWith(".md") && !(windows && (/[<>:"\\|?*\x00-\x1f]/u.test(name) || /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])\./iu.test(name)));
}

export async function* projectPromptTemplates(cwd: string, windows: boolean): AsyncGenerator<ProjectText> {
	const seen = new Set<string>();
	const { prompts } = await projectResourceDirs(cwd);
	for (const dir of prompts) {
		for (const file of projectFiles(dir, true)) {
			const name = path.basename(file.path);
			if (!validTemplateName(name, windows) || seen.has(file.real)) continue;
			seen.add(file.real);
			yield { path: file.path, content: await readProjectResourceText(file.real) };
		}
	}
}

function templateEntries(dir: string, staged = false) {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter(entry => entry.name.endsWith(".md") && (entry.isFile() || entry.isSymbolicLink()));
	} catch (error) {
		if (staged && !isNativeError(error, "not-found")) throw error;
		return [];
	}
}

function projectFiles(dir: string, staged = false) {
	const resolve = staged ? existingRealpath : safeRealpath;
	const root = resolve(dir);
	if (root === undefined || (staged && dir !== root)) return [];
	const files: { path: string; real: string }[] = [];
	for (const entry of templateEntries(root, staged)) {
		const file = path.join(dir, entry.name);
		const real = resolve(file);
		if (!real || relativePathWithin(root, real, path) === undefined) continue;
		if (entry.isSymbolicLink() && !statSync(real, { throwIfNoEntry: false })?.isFile()) continue;
		files.push({ path: file, real });
	}
	return files;
}

function existingRealpath(file: string) {
	try { return realpathSync.native(file); }
	catch (error) { if (!isNativeError(error, "not-found")) throw error; }
}
