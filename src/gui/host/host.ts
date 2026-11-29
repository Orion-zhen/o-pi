import path from "node:path";
import type { Worktree } from "./workspace/workspace-path.ts";
import { isSshLocation } from "../shared/workspace-location.ts";
import { createWorkspaceManager, withWorkspaceLocation, type WorkspaceLocation } from "./workspace/location.ts";
import type { Attention } from "../../harness/notification/attention.ts";
import { stat } from "node:fs/promises";
import { SessionManager, VERSION, type SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { checkForNewPiVersion } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/version-check.js";
import type { GuiEvent } from "../shared/protocol/events.ts";
import type { WorkspaceQuery } from "../shared/protocol/queries.ts";
import type { GuiConfigDocument } from "../shared/config/preferences.ts";
import { lspManager } from "../../harness/lsp/index.ts";
import type { GuiLspServers } from "../shared/lsp.ts";
import { readLspServers } from "./workspace/lsp-servers.ts";
import { GuiSession } from "./session/session.ts";
import { GuiSessionCatalog } from "./catalog/sessions.ts";
import { readSessionPaths } from "./catalog/session-index.ts";
import { renameHistoryFile } from "./catalog/history-file.ts";
import { SessionSearch } from "./catalog/session-search.ts";
import { GuiClient } from "./client.ts";
import { prepareSessionDeletion } from "./catalog/delete-session.ts";
import { listWorkspaceFiles, previewWorkspaceFile } from "./workspace/workspace-files.ts";
import { readWorkspaceGit } from "./workspace/workspace-git.ts";
import type { WorkspaceEntry, WorkspaceGit, WorkspacePreview } from "../shared/workspace.ts";
import { readGuiConfig, readGuiDefaults } from "./config/preferences.ts";
import { StartupChangelog } from "./changelog.ts";

/** 共享服务与会话目录。执行资源的准入和收尾由逻辑会话管理。 */
export class GuiHost {
	readonly sessions = new Map<string, GuiSession>();
	readonly clients = new Set<GuiClient>();
	readonly changelog = new StartupChangelog();
	private versionCheck: Promise<string | null> | undefined;
	private projectTrust = new Map<string, boolean>();
	private workbenchController = new AbortController();
	private pendingGit = new Map<string, Promise<WorkspaceGit | null>>();
	readonly catalog = new GuiSessionCatalog({
		publish: (value, workspaces, invalidated) => {
			this.emit({ type: "sessions", value }); this.emit({ type: "workspaces", value: workspaces });
			if (invalidated === null || invalidated.length) this.emit({ type: "historyInvalidated", workspaces: invalidated });
		},
		protectedWorkspaces: () => [this.workspaceRoot, ...[...this.sessions.values()]
			.filter((session) => session.observed || session.activity.state !== "idle").map((session) => session.cwd)],
		scope: () => {
			const clients = [...this.clients];
			return clients.some((client) => client.allSessions) ? undefined
				: clients.length ? clients.map((client) => client.selected?.cwd ?? this.workspaceRoot) : [this.workspaceRoot];
		},
		reportError: (error) => { if (!this.closed) this.reportError(error); },
	});
	readonly sessionSearch = new SessionSearch();
	private startupError: string | null = null;
	workspaceRoot = "";
	get localRoot() { return isSshLocation(this.workspaceRoot) || !this.workspaceRoot ? process.cwd() : this.workspaceRoot; }
	initial: GuiSession | undefined;
	private listeners = new Set<(event: GuiEvent) => void>();
	private tasks = new Set<Promise<unknown>>();
	private historyMutation: Promise<void> = Promise.resolve();
	private storageMutation: Promise<void> = Promise.resolve();
	private closed = false;
	private activityPending = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private deleting = new Set<string>();
	private cache = readGuiDefaults().sessionCache;

	private notifyAttention(value: Attention): void {
		if (this.closed || process.env.OPI_NO_NOTIFICATIONS === "1") return;
		if ([...this.clients].some((client) => client.focused)) return;
		const sent = new Set<string>();
		for (const client of this.clients) {
			const destination = client.notificationDestination;
			if (!destination || sent.has(destination)) continue;
			sent.add(destination);
			client.emit({ type: "notification", value });
		}
	}

	checkVersion(): Promise<string | null> {
		return this.versionCheck ??= checkForNewPiVersion(VERSION).then((release) => release?.version ?? null);
	}
	createClient(sessionId?: string): GuiClient {
		if (this.closed) throw new Error("宿主已关闭。");
		const client = new GuiClient(this);
		this.clients.add(client);
		const session = (sessionId ? this.sessions.get(sessionId) : undefined) ?? this.initial;
		if (session) void client.select(session).catch((error: unknown) => client.reportError(error));
		return client;
	}
	async start(cwd: string): Promise<void> {
		if (this.closed) throw new Error("宿主已关闭。");
		this.catalog.watch();
		this.applyGuiConfig(await readGuiConfig());
		await withWorkspaceLocation(cwd, process.cwd(), this.workbenchController.signal, async (workspace, takeRemote) => {
			if (!isSshLocation(workspace.cwd) && !(await stat(workspace.sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
			const session = this.newSession(workspace, { type: "session_start", reason: "startup" });
			// 启动期间连接的页面也需要收到项目信任等交互。
			if (!this.initial) this.initial = session;
			for (const client of this.clients) if (!client.selected) void client.select(session, undefined, takeRemote).catch(error => client.reportError(error));
			try { await session.ensure(undefined, takeRemote); }
			catch (error) { if (this.initial === session) this.initial = undefined; throw error; }
			this.acceptInitial(session);
		});
	}
	acceptInitial(session: GuiSession): void {
		if (this.workspaceRoot || this.closed) return;
		this.initial = session;
		this.startupError = null;
		this.workspaceRoot = session.cwd;
		this.emit({ type: "workspaceRoot", path: session.cwd });
		this.catalog.schedule();
		for (const client of this.clients) if (!client.selected) void client.select(session).catch(error => client.reportError(error));
		this.refreshModelCatalog(session);
	}
	/** 启动时给 initial 会话补一次联网刷新，不阻塞启动；关闭或超时即取消，失败只落 notice。 */
	private refreshModelCatalog(session: GuiSession): void {
		if (this.closed || process.env.PI_OFFLINE !== undefined) return;
		const execution = session.execution;
		if (!execution) return;
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 15_000);
		timeout.unref();
		this.track(
			execution
				.refreshModelCatalog(AbortSignal.any([controller.signal, this.workbenchController.signal]))
				.finally(() => clearTimeout(timeout)),
		);
	}
	applyGuiConfig(document: GuiConfigDocument): void {
		if (document.state === "ready") {
			const cache = document.value.sessionCache;
			if (cache.idleLimit !== this.cache.idleLimit || cache.idleMs !== this.cache.idleMs) {
				this.cache = cache;
				const scheduled = this.timer !== undefined;
				clearTimeout(this.timer);
				this.timer = undefined;
				if (scheduled) this.scheduleCollection();
			}
		}
		this.emit({ type: "guiConfig", value: document });
	}
	queryWorkspace(query: Extract<WorkspaceQuery, { query: "previewFile" }>, tree: Worktree): Promise<WorkspacePreview>;
	queryWorkspace(query: Extract<WorkspaceQuery, { query: "lspServers" }>, tree: Worktree): Promise<GuiLspServers>;
	queryWorkspace(query: Extract<WorkspaceQuery, { query: "workspaceFiles" | "workspaceGit" | "lspServers" }>, tree: Worktree): Promise<WorkspaceEntry[] | WorkspaceGit | GuiLspServers | null>;
	async queryWorkspace(query: WorkspaceQuery, tree: Worktree) {
		if (query.query === "lspServers") return readLspServers(tree);
		const signal = this.workbenchController.signal;
		const git = () => {
			let pending = this.pendingGit.get(query.cwd);
			if (!pending) {
				pending = readWorkspaceGit(tree, signal).finally(() => this.pendingGit.delete(query.cwd));
				this.pendingGit.set(query.cwd, pending);
			}
			return pending;
		};
		if (query.query === "workspaceFiles") return listWorkspaceFiles(tree, query.path);
		if (query.query === "workspaceGit") return git();
		const preview = await previewWorkspaceFile(tree, query.path, signal, git());
		signal.throwIfAborted();
		return preview;
	}
	track<T>(task: Promise<T>): Promise<T> {
		this.tasks.add(task);
		return task.finally(() => this.tasks.delete(task));
	}
	emit(event: GuiEvent): void { for (const listener of this.listeners) listener(event); }
	reportStartupError(error: unknown): void {
		if (this.workspaceRoot) return;
		this.startupError = error instanceof Error ? error.message : String(error);
		this.emit({ type: "startupError", message: this.startupError });
	}
	reportError(error: unknown): void { this.emit({ type: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" }); }
	subscribe(listener: (event: GuiEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	replay(listener: (event: GuiEvent) => void): void {
		if (this.startupError !== null) listener({ type: "startupError", message: this.startupError });
		if (this.workspaceRoot) listener({ type: "workspaceRoot", path: this.workspaceRoot });
		if (this.catalog.value) listener({ type: "sessions", value: this.catalog.value });
		if (this.catalog.workspaces) listener({ type: "workspaces", value: this.catalog.workspaces });
		listener({ type: "activity", value: this.activity });
	}
	private get activity() {
		return [...this.sessions.values()].filter((session) => !session.pending).map((session) => session.activity);
	}
	private activityChanged(): void {
		if (this.closed || this.activityPending) return;
		this.activityPending = true;
		queueMicrotask(() => {
			this.activityPending = false;
			if (!this.closed) this.emit({ type: "activity", value: this.activity });
		});
	}
	register(manager: SessionManager, event: SessionStartEvent = { type: "session_start", reason: "resume" }): GuiSession {
		if (this.closed) throw new Error("宿主已关闭。");
		const existing = this.sessions.get(manager.getSessionId());
		if (existing) {
			if (existing.file !== manager.getSessionFile()) throw new Error("会话标识重复，请导入为新会话。");
			return existing;
		}
		const session = new GuiSession(manager, this.projectTrust, event,
			(changed) => { if (changed) this.activityChanged(); this.scheduleCollection(); }, () => this.catalog.schedule(), (value) => this.notifyAttention(value));
		this.sessions.set(session.id, session);
		this.activityChanged();
		return session;
	}
	newSession(workspace: WorkspaceLocation, event: SessionStartEvent = { type: "session_start", reason: "new" }): GuiSession {
		return this.register(createWorkspaceManager(workspace), event);
	}
	async openFile(file: string): Promise<GuiSession> {
		file = path.resolve(file);
		if (this.deleting.has(file)) throw new Error("会话正在删除。");
		const existing = [...this.sessions.values()].find((session) => session.file === file);
		if (existing) return existing;
		if (!(await stat(file)).isFile()) throw new Error("会话路径不是文件。");
		const manager = SessionManager.open(file);
		return this.register(manager);
	}
	scheduleCollection(): void {
		if (this.closed || this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.collect().catch((error: unknown) => this.reportError(error));
		}, this.cache.idleMs);
		this.timer.unref();
	}
	async collect(): Promise<void> {
		const cutoff = Date.now() - this.cache.idleMs;
		const idle = [...this.sessions.values()].filter((session) => session.lastUsed <= cutoff && session.canRelease)
			.sort((a, b) => b.lastUsed - a.lastUsed);
		for (const session of idle.slice(this.cache.idleLimit)) {
			// 等待其他会话释放后，候选会话可能已经重新使用。
			if (session.lastUsed <= cutoff) await session.release();
		}
		if ([...this.sessions.values()].some((session) => session.needsCollection)) this.scheduleCollection();
	}
	private changeHistory<T>(operation: () => Promise<T>): Promise<T> {
		const pending = this.historyMutation.then(operation);
		this.historyMutation = pending.then(() => {}, () => {});
		return pending;
	}
	rename(file: string, name: string, client: GuiClient): Promise<void> {
		return this.changeHistory(async () => {
			const target = [...this.sessions.values()].find((session) => session.file === file);
			const rename = () => renameHistoryFile(file, name);
			if (target) await target.rename(name, client.forSession(target), rename);
			else await rename();
			await this.catalog.refresh();
		});
	}
	manageStorage<T>(operation: () => Promise<T>): Promise<T> {
		const pending = this.storageMutation.then(operation);
		this.storageMutation = pending.then(() => {}, () => {});
		return pending;
	}
	async remove(files: string[], verify?: () => Promise<void>): Promise<void> {
		const navigation: Promise<void>[] = [];
		try { await this.changeHistory(() => this.removeFiles(files, navigation, verify)); }
		finally { await Promise.all(navigation); }
	}
	private async replaceDeleted(session: GuiSession): Promise<void> {
		const viewers = [...this.clients].filter(client => client.selected === session);
		const initial = this.initial === session;
		if (initial) this.initial = undefined;
		for (const client of viewers) client.clearSelection();
		if (!viewers.length && !initial) return;
		const next = this.newSession(session);
		if (initial) this.initial = next;
		await Promise.all(viewers.map(client => client.select(next).catch(error => {
			client.reportError(`打开替代会话失败：${error instanceof Error ? error.message : String(error)}`);
		})));
	}
	private async removeFiles(files: string[], navigation: Promise<void>[], verify?: () => Promise<void>) {
		const normalized = [...new Set(files.map((file) => path.resolve(file)))];
		const affected = [...this.sessions.values()].filter((session) => normalized.includes(session.file));
		try {
			for (const session of affected) session.reserveDeletion();
			for (const file of normalized) this.deleting.add(file);
			for (const session of affected) if (!await session.confirmDeletion()) return;
			const plan = await prepareSessionDeletion(normalized, new Set(affected.map((session) => session.file)), readSessionPaths);
			await plan.verify();
			await verify?.();
			for (const session of affected) await session.prepareDeletion();
			const removed = new Set<string>();
			try { await plan.remove((file) => removed.add(file)); }
			finally {
				const deleted = affected.filter((session) => removed.has(session.file));
				for (const session of deleted) { session.deleted(); this.sessions.delete(session.id); }
				if (removed.size) this.emit({ type: "sessionsDeleted", ids: deleted.map((session) => session.id), paths: [...removed] });
				this.activityChanged();
				for (const session of deleted) navigation.push(this.replaceDeleted(session).catch(error => this.reportError(error)));
			}
		} finally {
			for (const file of normalized) this.deleting.delete(file);
			for (const session of affected) session.cancelDeletion();
			await this.catalog.refresh();
		}
	}
	async dispose(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.workbenchController.abort();
		const catalogClosed = this.catalog.dispose();
		clearTimeout(this.timer);
		for (const client of [...this.clients]) client.close();
		const results = await Promise.allSettled([...this.sessions.values()].map((session) => session.close()));
		await Promise.allSettled([...this.tasks]);
		results.push(...await Promise.allSettled([catalogClosed, lspManager.reload()]));
		this.sessions.clear(); this.listeners.clear();
		const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
		if (errors.length) throw new AggregateError(errors, "宿主资源释放失败。");
	}
}
