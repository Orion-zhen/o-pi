import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from "node:path";
import { getPathComparisonKey, pathsEqual, resolvePath } from "../../platform/storage/agent-paths.ts";
import { ancestorDirectories } from "../../workspace/resources/paths.ts";
import type { ProjectText } from "../../workspace/resources/text.ts";
import { contextNames, projectInstructionDirs } from "./project-context.ts";

function nestedWorktree(cwd: string) {
	for (const dir of ancestorDirectories(cwd)) {
		const git = join(dir, ".git");
		try {
			const stat = statSync(git, { throwIfNoEntry: false });
			if (!stat) continue;
			if (!stat.isFile()) return;
			const content = readFileSync(git, "utf8").trim();
			if (!content.startsWith("gitdir: ")) return;
			const gitDir = resolve(dir, content.slice(8).trim());
			if (!existsSync(join(gitDir, "HEAD"))) return;
			const common = realpathSync(resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim()));
			const main = dirname(common);
			const rel = relative(main, realpathSync(dir));
			if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return;
			if (!pathsEqual(realpathSync(join(main, ".git")), common)) return;
			return { dir, main };
		} catch { return; }
	}
}

function readInstruction(dir: string, seen?: ReadonlySet<string>, shadowed?: string) {
	for (const name of contextNames) {
		const path = join(dir, name);
		try {
			if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
			if (shadowed && pathsEqual(join(realpathSync(dir), name), shadowed)) return;
			const target = realpathSync(path);
			const key = getPathComparisonKey(target);
			if (seen?.has(key)) return;
			return { key, file: { path, content: readFileSync(target, "utf8").replace(/^\uFEFF/, "") } };
		} catch (error) { console.warn(`Could not read ${path}: ${error}`); }
	}
}

export function loadProjectContextFiles({ cwd, agentDir }: { cwd: string; agentDir: string }): ProjectText[] {
	const root = resolvePath(cwd);
	const personal = readInstruction(resolvePath(agentDir));
	const files = personal ? [personal.file] : [];
	const seen = new Set(personal ? [personal.key] : []);
	// 先确认 worktree 实际选中的文件，再按祖先顺序去重。
	const worktree = nestedWorktree(root);
	const local = worktree && readInstruction(worktree.dir);
	const shadowed = worktree && local && join(worktree.main, basename(local.file.path));
	for (const dir of projectInstructionDirs(root)) {
		const atWorktree = dir === worktree?.dir;
		if (atWorktree && local && seen.has(local.key)) continue;
		const entry = atWorktree ? local : readInstruction(dir, seen, shadowed);
		if (!entry) continue;
		seen.add(entry.key);
		files.push(entry.file);
	}
	return files;
}
