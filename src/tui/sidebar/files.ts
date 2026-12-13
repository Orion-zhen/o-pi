import { fuzzyFilter } from "@earendil-works/pi-tui";
import { indexWorkspaceGit } from "../../client/workspace/git.ts";
import { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import { workspaceTreeRows } from "../../client/workspace/workspace-tree-rows.ts";
import type { Remote } from "../../client/latest-request.ts";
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

export class FileList {
	private readonly scope: WorkspaceState;
	current: string | undefined;
	private otherView: string | undefined;
	private paths: Remote<string[]> | undefined;
	private search: AbortController | undefined;

	constructor(private ui: Workbench, cwd: string, private changed: () => void) {
		this.scope = new WorkspaceState(cwd, request => ui.client.query(request, null));
		this.scope.subscribe(changed);
	}

	get cwd() { return this.scope.cwd; }
	get changes() { return this.scope.read().onlyChanges; }

	cancel() {
		this.scope.cancel();
		this.filter(undefined);
	}

	refresh(query?: string) {
		this.scope.refresh();
		if (query) {
			this.filter(undefined);
			this.filter(query);
		}
	}

	toggleChanges(current: string | undefined) {
		this.current = this.otherView ?? current;
		this.otherView = current;
		this.scope.update({ onlyChanges: !this.changes });
		this.scope.refresh();
		return this.current;
	}

	filter(query: string | undefined) {
		if (query === undefined) {
			this.search?.abort();
			this.search = this.paths = undefined;
			return;
		}
		if (!query || this.changes || this.search) return;
		const request = this.search = new AbortController();
		this.paths = { state: "loading" };
		const finish = (result: Remote<string[]>) => {
			if (request.signal.aborted) return;
			this.paths = result;
			this.changed();
		};
		void this.ui.client.workspacePaths(this.scope.cwd, request.signal).then(
			value => finish({ state: "ready", value }),
			error => finish({ state: "error", message: error instanceof Error ? error.message : String(error) }),
		);
	}

	private file(path: string, label: string, change?: GitChange): PanelRow {
		const deleted = change?.status === "D";
		return {
			value: path, label,
			run: () => this.ui.popups.preview(this.scope, path, this.changes || deleted),
			...(!deleted && { reference: () => this.ui.referenceFile(path) }),
		};
	}

	rows(query: string | undefined, current: string | undefined) {
		const { theme } = this.ui;
		const { git, directories, expanded, onlyChanges } = this.scope.read();
		const index = indexWorkspaceGit(git.state === "ready" ? git.value : null);
		const rows: PanelRow[] = [];
		let empty = theme.muted("无匹配项");
		if (onlyChanges) {
			if (git.state === "loading") empty = theme.muted("正在读取…");
			else if (git.state === "error") empty = theme.danger(line(git.message));
			else if (!git.value) empty = theme.muted("当前工作区不是 Git 仓库");
			else if (!index.changes.size) empty = theme.muted("暂无变更");
			const changes = [...index.changes.values()].sort((a, b) => Number(a.staged === "only") - Number(b.staged === "only") || a.path.localeCompare(b.path));
			for (const change of fuzzyFilter(changes, query ?? "", item => item.path)) {
				const stage = change.staged === "only" ? theme.good("已暂存") : change.staged === "partial" ? theme.warning("部分暂存") : theme.muted("未暂存");
				rows.push(this.file(change.path, `${stage} ${marker(theme, change)} ${line(change.path)}`, change));
			}
		} else if (query) {
			if (this.paths?.state === "error") empty = theme.danger(line(this.paths.message));
			else if (this.paths?.state !== "ready") empty = theme.muted("搜索中…");
			else for (const path of fuzzyFilter(this.paths.value, query, path => path).slice(0, 200)) {
				const change = index.changes.get(path);
				rows.push(this.file(path, `${marker(theme, change)} ${line(path)}`, change));
			}
		} else {
			for (const row of workspaceTreeRows(directories, expanded, index)) {
				if (row.kind === "hint") {
					const hint = (row.error ? theme.danger : theme.muted)(line(row.message));
					const parent = rows.at(-1);
					if (parent) parent.label += "  " + hint;
					else empty = hint;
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
		}
		return { rows, index: rows.findIndex(row => row.value === current), empty };
	}
}
