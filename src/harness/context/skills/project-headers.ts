import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import ignore from "ignore";
import { projectResourceDirs } from "../../workspace/resources/paths.ts";
import { isNativeError } from "../../workspace/filesystem/kernel/native-error.ts";
import { readProjectResource, readProjectResourceText, type ProjectText } from "../../workspace/resources/text.ts";

const ignoreFiles = [".gitignore", ".ignore", ".fdignore"];

/** 在项目所在机器扫描，发现时只传回技能头部。 */
export async function* projectSkillHeaders(root: string): AsyncGenerator<ProjectText> {
	const { skills } = await projectResourceDirs(root);
	for (const dir of skills) {
		if (await realpath(dir).catch(missing) === dir) yield* scanSkills(dir, dir, ignore());
	}
}

async function addIgnoreRules(matcher: ignore.Ignore, dir: string, relative: string, entries: Dirent[]) {
	for (const name of ignoreFiles) {
		if (!entries.some(entry => entry.name === name && entry.isFile())) continue;
		const rules = await readProjectResourceText(path.join(dir, name));
		// 与 Pi 一样，把子目录规则绑定到相对于技能发现根的前缀。
		for (let rule of rules.split(/\r?\n/u)) {
			if (!rule.trim() || rule.trimStart().startsWith("#")) continue;
			const negative = rule.startsWith("!");
			rule = rule.replace(/^!|^\\(?=!)/u, "").replace(/^\//u, "");
			matcher.add((negative ? "!" : "") + (relative ? relative + "/" : "") + rule);
		}
	}
}

async function* scanSkills(root: string, dir: string, matcher: ignore.Ignore): AsyncGenerator<ProjectText> {
	const entries = await readdir(dir, { withFileTypes: true });
	const relative = path.relative(root, dir);
	await addIgnoreRules(matcher, dir, relative, entries);
	const visible = entries.filter(entry => !entry.name.startsWith(".") && entry.name !== "node_modules"
		&& !matcher.ignores(path.join(relative, entry.name) + (entry.isDirectory() ? "/" : "")));
	const declared = visible.find(entry => entry.name === "SKILL.md" && entry.isFile());
	if (declared) {
		yield await skillHeader(path.join(dir, declared.name));
		return;
	}
	for (const entry of visible.sort((a, b) => a.name.localeCompare(b.name))) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (await realpath(file) === file) yield* scanSkills(root, file, matcher);
		} else if (!relative && entry.isFile() && entry.name.endsWith(".md")) {
			yield await skillHeader(file);
		}
	}
}

export async function readProjectSkill(file: string): Promise<Buffer> {
	if (await realpath(file) !== file) throw new Error(`Project skill path changed: ${file}`);
	return (await readProjectResource(file)).bytes;
}

async function skillHeader(file: string): Promise<ProjectText> {
	const text = new TextDecoder().decode(await readProjectSkill(file));
	const content = /^---[\s\S]*?(?:\r\n|[\r\n])---/u.exec(text)?.[0] ?? "";
	return { path: file, content };
}

function missing(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
}
