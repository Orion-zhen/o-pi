import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { minimatch } from "minimatch";
import ignore from "ignore";
import { skipNativeIoError } from "../../workspace/filesystem/kernel/native-error.ts";
import { safeRealpath } from "../../workspace/resources/paths.ts";
import { normalizePath, resolvePath } from "../../platform/storage/agent-paths.ts";

export type MarkdownKind = "pi-skills" | "agents-skills" | "prompts" | "recursive-prompts";
const posix = (path: string) => path.split(sep).join("/");

function optional<T>(read: () => T) {
	try { return read(); } catch (error) { return skipNativeIoError(error); }
}

/** 技能目录中 SKILL.md 优先。自动发现的模板只查直属文件，显式模板目录递归读取。 */
export function markdownPaths(root: string, kind: MarkdownKind): string[] {
	const stats = optional(() => statSync(root, { throwIfNoEntry: false }));
	if (!stats?.isDirectory()) return stats?.isFile() && root.endsWith(".md") ? [root] : [];
	const found: string[] = [], rules = ignore();
	function visit(dir: string, ancestors: ReadonlySet<string>) {
		const real = safeRealpath(dir);
		if (!real || ancestors.has(real)) return;
		const branch = new Set(ancestors).add(real);
		const prefix = dir === root ? "" : `${posix(relative(root, dir))}/`;
		for (const name of [".gitignore", ".ignore", ".fdignore"]) {
			const file = join(dir, name);
			if (!optional(() => statSync(file, { throwIfNoEntry: false }))?.isFile()) continue;
			const content = optional(() => readFileSync(file, "utf8"));
			if (!content) continue;
			const lines = content.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith("#"));
			rules.add(lines.map(line => `${line.startsWith("!") ? "!" : ""}${prefix}${line.replace(/^!?\/?/, "")}`));
		}
		const skills = kind === "pi-skills" || kind === "agents-skills";
		if (skills && optional(() => statSync(join(dir, "SKILL.md"), { throwIfNoEntry: false }))?.isFile() && !rules.ignores(`${prefix}SKILL.md`)) {
			found.push(join(dir, "SKILL.md")); return;
		}
		for (const entry of optional(() => readdirSync(dir, { withFileTypes: true })) ?? []) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const path = join(dir, entry.name);
			const info = entry.isSymbolicLink() ? optional(() => statSync(path, { throwIfNoEntry: false })) : entry;
			if (!info || rules.ignores(`${prefix}${entry.name}${info.isDirectory() ? "/" : ""}`)) continue;
			if (info.isDirectory()) { if (kind !== "prompts") visit(path, branch); }
			else if (info.isFile() && entry.name.endsWith(".md") && (!skills || (kind === "pi-skills") === (dir === root))) found.push(path);
		}
	}
	visit(root, new Set());
	return found;
}

export function configuredPaths(base: string, entries: readonly string[], kind: MarkdownKind) {
	const pattern = (s: string) => /^[!+-]|[*?]/.test(s);
	const patterns = entries.filter(pattern);
	const includes = patterns.filter(p => !/^[!+-]/.test(p));
	const enabled = (path: string, auto: boolean) => {
		const paths = basename(path) === "SKILL.md" ? [path, dirname(path)] : [path];
		const match = (p: string, exact: boolean) => paths.some(file => {
			const target = posix(normalizePath(p));
			const rel = posix(relative(base, file));
			return exact ? [posix(file), rel].includes(target.replace(/^\.\//, "")) : [posix(file), rel, basename(file)].some(value => minimatch(value, target));
		});
		return !patterns.some(p => p.startsWith("-") && match(p.slice(1), true)) &&
			(patterns.some(p => p.startsWith("+") && match(p.slice(1), true)) ||
				((auto || !includes.length || includes.some(p => match(p, false))) && !patterns.some(p => p.startsWith("!") && match(p.slice(1), false))));
	};
	return { explicit: () => entries.filter(p => !pattern(p)).flatMap(p => markdownPaths(resolvePath(p, base), kind)).map(path => ({ path, enabled: enabled(path, false) })),
		auto: (dir: string, mode: MarkdownKind) => markdownPaths(dir, mode).map(path => ({ path, enabled: enabled(path, true) })) };
}
