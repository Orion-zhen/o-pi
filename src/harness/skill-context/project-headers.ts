import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import ignore from "ignore";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { readProjectResourceText, type ProjectText } from "../prompt-resources/project-text.ts";

const native = new NodeNativeFileSystem();
const ignoreFiles = [".gitignore", ".ignore", ".fdignore"];

/** 在项目所在机器扫描。只返回 frontmatter，正文在实际加载技能时读取。 */
export async function projectSkillHeaders(root: string): Promise<ProjectText[]> {
	const ancestors = [root];
	for (let dir = root; ; dir = path.dirname(dir)) {
		if (await lstat(path.join(dir, ".git")).catch(missing)) break;
		const parent = path.dirname(dir);
		if (parent === dir) { ancestors.length = 1; break; }
		ancestors.push(parent);
	}
	const headers: ProjectText[] = [];
	for (const ancestor of ancestors) {
		for (const subdir of [".pi/skills", ".agents/skills"]) {
			const dir = path.join(ancestor, subdir);
			if (await realpath(dir).catch(missing) === dir) await scanSkills(dir, dir, ignore(), headers);
		}
	}
	return headers;
}

async function scanSkills(root: string, dir: string, matcher: ignore.Ignore, headers: ProjectText[]) {
	const entries = await readdir(dir, { withFileTypes: true });
	const relative = path.relative(root, dir);
	for (const name of ignoreFiles) {
		if (!entries.some(entry => entry.name === name && entry.isFile())) continue;
		const rules = await readProjectResourceText(native, path.join(dir, name));
		// 与 Pi 一样，把子目录规则绑定到相对于技能发现根的前缀。
		for (let rule of rules.split(/\r?\n/u)) {
			if (!rule.trim() || rule.trimStart().startsWith("#")) continue;
			const negative = rule.startsWith("!");
			rule = rule.replace(/^!|^\\(?=!)/u, "").replace(/^\//u, "");
			matcher.add((negative ? "!" : "") + (relative ? relative + "/" : "") + rule);
		}
	}
	const visible = entries.filter(entry => !entry.name.startsWith(".") && entry.name !== "node_modules"
		&& !matcher.ignores(path.join(relative, entry.name) + (entry.isDirectory() ? "/" : "")));
	const declared = visible.find(entry => entry.name === "SKILL.md" && entry.isFile());
	if (declared) {
		headers.push(await skillHeader(path.join(dir, declared.name)));
		return;
	}
	for (const entry of visible.sort((a, b) => a.name.localeCompare(b.name))) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (await realpath(file) === file) await scanSkills(root, file, matcher, headers);
		} else if (!relative && entry.isFile() && entry.name.endsWith(".md")) {
			headers.push(await skillHeader(file));
		}
	}
}

async function skillHeader(file: string): Promise<ProjectText> {
	if (await realpath(file) !== file) throw new Error(`Project skill path changed: ${file}`);
	const text = await readProjectResourceText(native, file);
	const content = /^---[\s\S]*?(?:\r\n|[\r\n])---/u.exec(text)?.[0] ?? "";
	return { path: file, content };
}

function missing(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
}
