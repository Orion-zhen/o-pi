import type { WorkspaceGitIndex } from "./git.ts";
import type { GitChange, WorkspaceEntry } from "../../protocol/workspace.ts";
import type { Remote } from "../latest-request.ts";

export interface TreeEntry extends WorkspaceEntry { virtual?: boolean }
export type TreeRow = { key: string; depth: number } & (
	| { kind: "hint"; message: string; error: boolean }
	| { kind: "entry"; entry: TreeEntry; position: number; siblings: number;
		state: { change: GitChange | undefined; descendants: number; ignored: boolean } }
);

export function workspaceTreeRows(directories: Record<string, Remote<WorkspaceEntry[]>>, expanded: Set<string>, git: WorkspaceGitIndex): TreeRow[] {
	const rows: TreeRow[] = [];
	function visit(parent: TreeEntry | undefined, depth: number, parentIgnored: boolean) {
		const path = parent?.path ?? "";
		const hint = (message: string, error = false) => rows.push({ key: `hint:${path}`, kind: "hint", depth, message, error });
		const entries = new Map<string, TreeEntry>();
		if (!parent?.virtual) {
			const remote = directories[path];
			if (!remote || remote.state === "loading") { hint("正在读取…"); return; }
			if (remote.state === "error") { hint(remote.message, true); return; }
			for (const entry of remote.value) entries.set(entry.path, entry);
		}
		for (const [child, entry] of git.children.get(path) ?? []) if (!entries.has(child)) entries.set(child, { ...entry, virtual: true });
		if (!entries.size) { hint("空目录"); return; }
		const sorted = [...entries.values()].sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
		for (const [index, entry] of sorted.entries()) {
			const ignored = parentIgnored || git.ignored.has(entry.path);
			const state = { change: git.changes.get(entry.path), descendants: git.descendants.get(entry.path) ?? 0, ignored };
			rows.push({ key: entry.path, kind: "entry", entry, depth, position: index + 1, siblings: sorted.length, state });
			if (entry.kind === "directory" && expanded.has(entry.path)) visit(entry, depth + 1, ignored);
		}
	}
	visit(undefined, 0, false);
	return rows;
}
