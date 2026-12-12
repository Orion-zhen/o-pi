import { minimatch } from "minimatch";
import { relative } from "node:path";
import type { SourceInfo } from "../../workspace/resources/source.ts";

export function builtinSource(name: string, user: readonly string[], project: readonly string[], userDir: string, projectDir: string): SourceInfo | undefined {
	const path = `builtin:${name}`;
	function matches(entry: string, base: string) {
		const target = entry.slice(1).replaceAll("\\", "/").replace(/^\.\//, "");
		const rel = relative(base, path).replaceAll("\\", "/");
		return entry[0] === "!" ? minimatch(path, target) || minimatch(rel, target) : (entry[0] === "+" || entry[0] === "-") && (target === path || target === rel);
	}
	const override = project.findLast(entry => matches(entry, projectDir));
	const enabled = override ? override[0] === "+" : !user.some(e => e[0] === "-" && matches(e, userDir)) &&
		(user.some(e => e[0] === "+" && matches(e, userDir)) || !user.some(e => e[0] === "!" && matches(e, userDir)));
	if (enabled) return { path, source: "builtin", scope: override ? "project" : "user", origin: "top-level" };
}
