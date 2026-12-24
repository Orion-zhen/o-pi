import type { FilePreview, WorkspaceEntry, WorkspaceGit } from "../../protocol/workspace.ts";
import type { Query, WorkspaceQuery } from "../../protocol/queries.ts";
import { readResult, type Remote } from "../latest-request.ts";
import type { TreeEntry } from "./workspace-tree-rows.ts";

interface WorkbenchState {
	directories: Record<string, Remote<WorkspaceEntry[]>>;
	git: Remote<WorkspaceGit | null>;
	preview: { path: string; result: Remote<FilePreview> } | undefined;
	expanded: Set<string>;
}

/** 每个工作区独立持有展示状态和在途读取，不向后继工作区写入。 */
export class WorkspaceState {
	private state: WorkbenchState = {
		directories: {}, git: { state: "loading" }, preview: undefined, expanded: new Set(),
	};
	private listeners = new Set<() => void>();
	private pending = new Map<string, { dirty: boolean }>();
	constructor(readonly cwd: string, private query: Query<WorkspaceQuery>) {}

	read = () => this.state;
	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	private update(change: Partial<WorkbenchState>): void {
		this.state = { ...this.state, ...change };
		for (const listener of this.listeners) listener();
	}

	private loadDirectory(path: string) {
		const set = (result: Remote<WorkspaceEntry[]>) => this.update({ directories: { ...this.state.directories, [path]: result } });
		const previous = this.state.directories[path];
		const known = new Set<string>();
		if (previous?.state === "ready") {
			for (const entry of previous.value) if (entry.kind === "directory") known.add(entry.path);
		} else set({ state: "loading" });
		// 已知目录并发刷新，新列表只需补读从虚拟恢复为真实的展开目录。
		void this.load(`directory:${path}`, () => this.query({ query: "workspaceFiles", cwd: this.cwd, path }), result => {
			set(result);
			const { expanded } = this.state;
			if (result.state !== "ready" || path && !expanded.has(path)) return;
			for (const entry of result.value) {
				if (entry.kind === "directory" && expanded.has(entry.path) && !known.has(entry.path)) this.loadDirectory(entry.path);
			}
		});
		for (const child of known) if (this.state.expanded.has(child)) this.loadDirectory(child);
	}
	toggleDirectory({ path, virtual }: TreeEntry) {
		const expanded = new Set(this.state.expanded);
		const collapsed = expanded.delete(path);
		if (!collapsed) expanded.add(path);
		this.update({ expanded });
		if (!collapsed && !virtual) this.loadDirectory(path);
	}
	collapseAll = () => this.update({ expanded: new Set() });

	openFile = (path: string) => {
		const { preview } = this.state;
		if (preview?.path !== path) this.pending.delete("preview");
		if (preview?.path !== path || preview.result.state !== "ready") this.update({ preview: { path, result: { state: "loading" } } });
		void this.load("preview", () => this.query({ query: "previewFile", cwd: this.cwd, path }), result => this.update({ preview: { path, result } }));
	};
	closePreview = () => {
		this.pending.delete("preview");
		this.update({ preview: undefined });
	};
	refresh() {
		this.loadDirectory("");
		void this.load("git", () => this.query({ query: "workspaceGit", cwd: this.cwd }), git => this.update({ git }));
		if (this.state.preview) this.openFile(this.state.preview.path);
	}
	cancel(): void { this.pending.clear(); }

	/** 同一路径串行读取，期间的刷新合并为一次后续读取。 */
	private async load<T>(key: string, task: () => Promise<T>, receive: (result: Remote<T>) => void): Promise<void> {
		const previous = this.pending.get(key);
		if (previous) { previous.dirty = true; return; }
		const request = { dirty: false };
		this.pending.set(key, request);
		for (;;) {
			const result = await readResult(task);
			if (this.pending.get(key) !== request) return;
			if (request.dirty) { request.dirty = false; continue; }
			this.pending.delete(key);
			receive(result);
			return;
		}
	}
}
