import path from "node:path";
import { readWorkspaces } from "./workspaces.ts";
import type { WorkspaceInfo } from "../../protocol/session-snapshot.ts";
import type { SessionInfo } from "../../harness/session/history/types.ts";
import { readSessionIndex } from "../../harness/session/history/catalog.ts";
import { watchSessionDirectory } from "./session-watch.ts";

interface CatalogOptions {
	publish: (sessions: SessionInfo[], workspaces: WorkspaceInfo[], invalidated: string[] | null) => void;
	protectedWorkspaces: () => ReadonlySet<string>;
	scope: () => readonly string[];
	reportError: (error: unknown) => void;
}

/** 合并自动刷新，保留读取期间的变更。已发布状态只供 UI 重放，不作为磁盘查询来源。 */
export class SessionCatalog {
	value: SessionInfo[] | undefined;
	workspaces: WorkspaceInfo[] | undefined;
	private workspacesFor?: (active: ReadonlySet<string>) => WorkspaceInfo[];
	private pending: Promise<void> | undefined;
	// undefined 表示无需读取，空集只更新列表，null 使所有工作区的搜索失效。
	private changedDirectories: Set<string> | null | undefined;
	private closed = false;
	private unwatch: (() => void) | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private options: CatalogOptions) {}

	updateUsage(): WorkspaceInfo[] | undefined {
		if (!this.workspacesFor || !this.workspaces) return;
		const active = this.options.protectedWorkspaces();
		const pinned = this.workspaces.filter(item => item.inUse);
		if (pinned.length === active.size && pinned.every(item => active.has(item.path))) return;
		this.workspaces = this.workspacesFor(active);
		return this.workspaces;
	}

	watch(): void {
		this.unwatch = watchSessionDirectory((directory) => this.schedule(directory), this.options.reportError);
	}

	/** 无参数只更新列表范围。目录变更使对应工作区搜索失效，null 表示整个历史目录。 */
	schedule(directory?: string | null): void {
		if (this.closed) return;
		if (this.changedDirectories === undefined) this.changedDirectories = new Set();
		if (directory === null) this.changedDirectories = null;
		else if (directory !== undefined) this.changedDirectories?.add(directory);
		if (this.pending || this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.flush().catch(this.options.reportError);
		}, 100);
	}

	/** 显式刷新立即读取，并使正文搜索失效。 */
	refresh(): Promise<void> {
		if (this.closed) return Promise.resolve();
		clearTimeout(this.timer);
		this.timer = undefined;
		this.changedDirectories = null;
		return this.flush();
	}

	private flush(): Promise<void> { return this.pending ??= this.load(); }

	private async load(): Promise<void> {
		try {
			while (this.changedDirectories !== undefined && !this.closed) {
				const changed = this.changedDirectories;
				this.changedDirectories = undefined;
				const { sessions, files } = await readSessionIndex(this.options.scope());
				const paths = new Set(files.map(file => file.cwd));
				const workspacesFor = await readWorkspaces(paths, this.options.protectedWorkspaces());
				if (this.closed) return;
				this.workspacesFor = workspacesFor;
				const workspaces = workspacesFor(this.options.protectedWorkspaces());
				// 删除和替换也要通知旧工作区，不保存额外的文件索引。
				const invalidated = changed === null ? null : [...new Set([...(this.value ?? []), ...files]
					.filter((file) => changed.has(path.dirname(file.path))).map((file) => file.cwd))];
				this.workspaces = workspaces;
				this.value = sessions;
				this.options.publish(sessions, workspaces, invalidated);
			}
		} finally { this.pending = undefined; }
	}

	async dispose(): Promise<void> {
		this.closed = true;
		this.unwatch?.();
		clearTimeout(this.timer);
		if (this.pending) await Promise.allSettled([this.pending]);
	}
}
