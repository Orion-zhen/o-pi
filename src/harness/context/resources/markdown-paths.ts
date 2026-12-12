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

export function configuredPaths(base: string, entries: readonly string[]) {
	const pattern = (s: string) => /^[!+-]|[*?]/.test(s);
	const patterns = entries.filter(pattern);
	const includes = patterns.filter(p => !/^[!+-]/.test(p));

	function enabled(path: string, auto: boolean) {
		if (!patterns.length) return true;
		const paths = basename(path) === "SKILL.md" ? [path, dirname(path)] : [path];
		function matches(p: string, exact: boolean) {
			const target = posix(normalizePath(p));
			return paths.some(file => {
				const rel = posix(relative(base, file));
				if (exact) return [posix(file), rel].includes(target.replace(/^\.\//, ""));
				return [posix(file), rel, basename(file)].some(value => minimatch(value, target));
			});
		}
		if (patterns.some(p => p.startsWith("-") && matches(p.slice(1), true))) return false;
		if (patterns.some(p => p.startsWith("+") && matches(p.slice(1), true))) return true;
		if (!auto && includes.length && !includes.some(p => matches(p, false))) return false;
		return !patterns.some(p => p.startsWith("!") && matches(p.slice(1), false));
	}

	return {
		explicit(kind: MarkdownKind) {
			return entries.filter(p => !pattern(p)).flatMap(p => markdownPaths(resolvePath(p, base), kind))
				.map(path => ({ path, enabled: enabled(path, false) }));
		},
		auto(dir: string, kind: MarkdownKind) {
			return markdownPaths(join(base, dir), kind).map(path => ({ path, enabled: enabled(path, true) }));
		},
	};
}
