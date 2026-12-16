import type { FilePreview, WorkspaceEntry, WorkspaceGit } from "../../protocol/workspace.ts";
import type { Query, WorkspaceQuery } from "../../protocol/queries.ts";
import type { Remote } from "../latest-request.ts";
import type { TreeEntry } from "./workspace-tree-rows.ts";

function visibleExpanded(expanded: Set<string>) {
	const visible = new Map<string, boolean>();
	const check = (path: string): boolean => {
		const known = visible.get(path);
		if (known !== undefined) return known;
		const separator = path.lastIndexOf("/");
		const parent = path.slice(0, separator);
		const value = separator < 0 || expanded.has(parent) && check(parent);
		visible.set(path, value);
		return value;
	};
	return [...expanded].filter(check);
}

export type WorkspacePane = "sessions" | "files";

interface WorkbenchState {
	directories: Record<string, Remote<WorkspaceEntry[]>>;
	git: Remote<WorkspaceGit | null>;
	preview: { path: string; result: Remote<FilePreview> } | undefined;
	expanded: Set<string>;
	onlyChanges: boolean;
	filesOpen: boolean;
	pane: WorkspacePane;
}

/** 每个工作区独立持有展示状态和在途读取，不向后继工作区写入。 */
export class WorkspaceState {
	private state: WorkbenchState = {
		directories: {}, git: { state: "loading" }, preview: undefined, expanded: new Set(),
		onlyChanges: false, filesOpen: true, pane: "sessions",
	};
	private listeners = new Set<() => void>();
	private pending = new Map<string, { dirty: boolean }>();
	constructor(readonly cwd: string, private query: Query<WorkspaceQuery>) {}

	read = () => this.state;
	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	update(change: Partial<WorkbenchState>): void {
		this.state = { ...this.state, ...change };
		for (const listener of this.listeners) listener();
	}
	private loadDirectory(path: string) {
		const set = (result: Remote<WorkspaceEntry[]>) => this.update({ directories: { ...this.state.directories, [path]: result } });
		if (this.state.directories[path]?.state !== "ready") set({ state: "loading" });
		void this.load(`directory:${path}`, () => this.query({ query: "workspaceFiles", cwd: this.cwd, path }), set);
	}
	openFile(path: string) {
		this.selectPreview(path);
		void this.load(`preview:${path}`, () => this.query({ query: "previewFile", cwd: this.cwd, path }), result => this.update({ preview: { path, result } }));
	}
	refresh() {
		const { expanded, directories, preview } = this.state;
		this.loadDirectory("");
		for (const path of visibleExpanded(expanded)) if (directories[path]) this.loadDirectory(path);
		void this.load("git", () => this.query({ query: "workspaceGit", cwd: this.cwd }), git => this.update({ git }));
		if (preview) this.openFile(preview.path);
	}
	toggleDirectory({ path, virtual }: TreeEntry) {
		const { expanded, directories } = this.state;
		const next = new Set(expanded);
		const collapsed = next.delete(path);
		if (!collapsed) next.add(path);
		this.update({ expanded: next });
		if (collapsed) return;
		if (!virtual) this.loadDirectory(path);
		for (const child of visibleExpanded(next)) if (child.startsWith(`${path}/`) && directories[child]) this.loadDirectory(child);
	}
	cancel(): void { this.pending.clear(); }
	selectPreview(path: string | undefined): void {
		const previous = this.state.preview;
		if (previous && previous.path !== path) this.pending.delete(`preview:${previous.path}`);
		if (path === undefined) this.update({ preview: undefined });
		else if (previous?.path !== path || previous.result.state !== "ready") this.update({ preview: { path, result: { state: "loading" } } });
	}

	/** 同一路径串行读取，期间的刷新合并为一次后续读取。 */
	private async load<T>(key: string, task: () => Promise<T>, receive: (result: Remote<T>) => void): Promise<void> {
		const previous = this.pending.get(key);
		if (previous) { previous.dirty = true; return; }
		const request = { dirty: true };
		this.pending.set(key, request);
		while (request.dirty && this.pending.get(key) === request) {
			request.dirty = false;
			let result: Remote<T>;
			try { result = { state: "ready", value: await task() }; }
			catch (error) { result = { state: "error", message: error instanceof Error ? error.message : String(error) }; }
			if (this.pending.get(key) === request && !request.dirty) {
				this.pending.delete(key);
				receive(result);
			}
		}
	}
}
