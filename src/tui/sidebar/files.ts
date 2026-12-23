import { fuzzyFilter } from "@earendil-works/pi-tui";
import { indexWorkspaceGit } from "../../client/workspace/git.ts";
import { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import { workspaceTreeRows } from "../../client/workspace/workspace-tree-rows.ts";
import { readResult, type Remote } from "../../client/latest-request.ts";
import type { GitChange } from "../../protocol/workspace.ts";
import { line, type Theme } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import type { PanelRow } from "./sessions.ts";

function marker(theme: Theme, change?: GitChange) {
	if (!change) return theme.muted("\uf15b");
	const { status } = change;
	const color = status === "D" || status === "U" ? theme.danger : status === "A" || status === "?" ? theme.good : theme.warning;
	return color(status);
}

function changesByPath(changes: GitChange[]) {
	return new Map(changes.map(change => [change.path, change]));
}

function empty(message: string) {
	return { rows: [], empty: message };
}

export class FileList {
	private readonly scope: WorkspaceState;
	private paths: { query: string; controller: AbortController; result: Remote<string[]> } | undefined;

	constructor(private ui: Workbench, cwd: string, private changed: () => void) {
		this.scope = new WorkspaceState(cwd, ui.requests.workspace.query);
		this.scope.subscribe(changed);
	}

	get cwd() { return this.scope.cwd; }
	changes = false;

	cancel() { this.scope.cancel(); }

	refresh() {
		this.scope.refresh();
		if (this.paths) void this.resetPaths(this.paths.query);
	}

	toggleChanges() {
		this.changes = !this.changes;
		this.changed();
		this.refresh();
	}

	filter(query: string | undefined) {
		if (this.changes) return;
		if (this.paths && query !== undefined) this.paths.query = query;
		else void this.resetPaths(query);
	}

	private async resetPaths(query: string | undefined) {
		this.paths?.controller.abort();
		this.paths = undefined;
		if (!query) return;
		const controller = new AbortController();
		this.paths = { query, controller, result: { state: "loading" } };
		const result = await readResult(() => this.ui.client.workspacePaths(this.cwd, controller.signal));
		if (controller.signal.aborted) return;
		this.paths.result = result;
		this.changed();
	}

	private file(path: string, label: string, change?: GitChange): PanelRow {
		const deleted = change?.status === "D";
		return {
			value: path, label,
			run: () => this.ui.popups.preview(this.scope, path, this.changes || deleted),
			...(!deleted && { reference: () => this.ui.referenceFile(path) }),
		};
	}

	rows(gitQuery = "") {
		const { theme } = this.ui;
		const { git, directories, expanded } = this.scope.read();
		if (this.changes) {
			if (git.state === "loading") return empty(theme.muted("正在读取…"));
			if (git.state === "error") return empty(theme.danger(line(git.message)));
			if (!git.value) return empty(theme.muted("当前工作区不是 Git 仓库"));
			if (!git.value.changes.length) return empty(theme.muted("暂无变更"));
			const changes = [...changesByPath(git.value.changes).values()];
			changes.sort((a, b) => Number(a.staged === "only") - Number(b.staged === "only") || a.path.localeCompare(b.path));
			const matches = fuzzyFilter(changes, gitQuery, item => item.path);
			if (!matches.length) return empty(theme.muted("无匹配项"));
			const rows = matches.map(change => {
				const stage = change.staged === "only" ? theme.good("已暂存") : change.staged === "partial" ? theme.warning("部分暂存") : theme.muted("未暂存");
				return this.file(change.path, `${stage} ${marker(theme, change)} ${line(change.path)}`, change);
			});
			return { rows };
		}

		const workspace = git.state === "ready" ? git.value : null;
		if (this.paths?.query) {
			const { query, result } = this.paths;
			if (result.state === "error") return empty(theme.danger(line(result.message)));
			if (result.state === "loading") return empty(theme.muted("搜索中…"));
			const matches = fuzzyFilter(result.value, query, path => path).slice(0, 200);
			if (!matches.length) return empty(theme.muted("无匹配项"));
			const changes = changesByPath(workspace?.changes ?? []);
			const rows = matches.map(path => {
				const change = changes.get(path);
				return this.file(path, `${marker(theme, change)} ${line(path)}`, change);
			});
			return { rows };
		}

		const rows: PanelRow[] = [];
		for (const row of workspaceTreeRows(directories, expanded, indexWorkspaceGit(workspace))) {
			if (row.kind === "hint") {
				const hint = (row.error ? theme.danger : theme.muted)(line(row.message));
				const parent = rows.at(-1);
				if (!parent) return empty(hint);
				parent.label += "  " + hint;
				continue;
			}
			const { entry, state: { change, descendants, ignored } } = row;
			const indent = "  ".repeat(Math.min(row.depth, 6));
			const name = line(entry.name);
			if (entry.kind === "directory") {
				const icon = expanded.has(entry.path) ? "\uf07c" : "\uf07b";
				const label = (ignored ? theme.muted : theme.accent)(`${icon} ${name}/`);
				rows.push({ value: entry.path, label: indent + label + (descendants ? theme.warning(` ${descendants}`) : ""), run: () => this.scope.toggleDirectory(entry) });
			} else rows.push(this.file(entry.path, indent + marker(theme, change) + " " + (ignored ? theme.muted(name) : name), change));
		}
		return { rows };
	}
}
