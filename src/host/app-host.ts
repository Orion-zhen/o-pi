import type { AgentState } from "@earendil-works/pi-agent-core";
import pLimit from "p-limit";
import { milliseconds } from "../harness/platform/time.ts";
import type { SessionManager } from "../harness/session/history/manager.ts";
import path from "node:path";
import type { Worktree } from "../harness/workspace/worktree.ts";
import { availableRemoteProtocols } from "../harness/workspace/remote/connections/registry.ts";
import { isRemoteLocation } from "../harness/workspace/remote/connections/target.ts";
import { createWorkspaceManager, openHistoryManager, type WorkspaceLocation } from "../harness/session/history/location.ts";
import { withInitialSession } from "./startup.ts";
import type { Attention } from "../harness/integrations/attention.ts";
import { piUpdateNotice } from "../harness/integrations/pi-update.ts";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { SessionStartEvent } from "../harness/session/events.ts";
import type { ClientEvent } from "../protocol/events.ts";
import type { GuiConfigDocument } from "../protocol/config/preferences.ts";
import { lspManager } from "../harness/workspace/lsp/index.ts";
import { HostSession } from "./sessions/host-session.ts";
import { SessionCatalog } from "./catalog/session-catalog.ts";
import { readSessionPaths } from "../harness/session/history/catalog.ts";
import { assertWritableHistoryFile, prepareSessionDeletion } from "../harness/session/history/maintenance.ts";
import { SessionSearch } from "./search/scan-sessions.ts";
import { AppClient } from "./client.ts";
import { readWorkspaceGit } from "./workspace/workspace-git.ts";
import type { WorkspaceGit } from "../protocol/workspace.ts";
import { readGuiConfig, readGuiDefaults } from "./config/preferences.ts";

type Removal =
	| { kind: "workspace"; indexed: Set<string> }
	| { kind: "files"; navigation: Promise<void>[]; verify: (() => Promise<void>) | undefined };

/** 共享服务与会话目录。执行资源的准入和收尾由逻辑会话管理。 */
export class AppHost {
	readonly sessions = new Map<string, HostSession>();
	readonly clients = new Set<AppClient>();
	private projectTrust = new Map<string, boolean>();
	private lifetime = new AbortController();
	readonly signal = this.lifetime.signal;
	private pendingGit = new Map<string, Promise<WorkspaceGit | null>>();
	readonly catalog = new SessionCatalog({
		publish: (value, workspaces, invalidated) => {
			this.emit({ type: "sessions", value }); this.emit({ type: "workspaces", value: workspaces });
			if (invalidated === null || invalidated.length) this.emit({ type: "historyInvalidated", workspaces: invalidated });
		},
		protectedWorkspaces: () => this.protectedWorkspaces(),
		scope: () => this.clients.size ? Array.from(this.clients, client => client.selected?.cwd ?? this.workspaceRoot) : [this.workspaceRoot],
		reportError: (error) => { if (!this.closed) this.reportError(error); },
	});
	readonly sessionSearch = new SessionSearch(this.catalog.summaries);
	private startup: Promise<void> | undefined;
	private startupError: string | null = null;
	private pendingPiUpdate: string | undefined;
	workspaceRoot = "";
	get localRoot() { return isRemoteLocation(this.workspaceRoot) || !this.workspaceRoot ? process.cwd() : this.workspaceRoot; }
	initial: HostSession | undefined;
	private tasks = new Set<Promise<unknown>>();
	private readonly historyQueue = pLimit(1);
	readonly manageStorage = pLimit(1);
	private get closed() { return this.signal.aborted; }
	private activityPending = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private deleting = new Set<string>();
	private removingWorkspace: string | undefined;
	private cache = readGuiDefaults().session_cache;

	constructor(readonly exportHtml?: (manager: SessionManager, state: Pick<AgentState, "systemPrompt" | "tools">) => Promise<string>) {}

	private notifyAttention(value: Attention): void {
		if (this.closed || process.env.OPI_NO_NOTIFICATIONS === "1") return;
		const foreground = [...this.clients].filter((client) => client.focused);
		if (foreground.length) {
			for (const client of foreground) {
				if (client.selected?.id !== value.sessionId) client.emit({ type: "sessionAttention", value });
			}
			return;
		}
		const sent = new Set<string>();
		for (const client of this.clients) {
			const destination = client.notificationDestination;
			if (!destination || sent.has(destination)) continue;
			sent.add(destination);
			client.emit({ type: "notification", value });
		}
	}

	createClient(sessionId?: string): AppClient {
		if (this.closed) throw new Error("宿主已关闭。");
		const client = new AppClient(this);
		this.clients.add(client);
		const session = (sessionId ? this.sessions.get(sessionId) : undefined) ?? this.initial;
		if (session) void client.select(session).catch((error: unknown) => client.reportError(error));
		return client;
	}
	async start(cwd: string, startupConfig?: Promise<GuiConfigDocument>): Promise<void> {
		if (this.closed) throw new Error("宿主已关闭。");
		return this.startup ??= this.startInitial(cwd, startupConfig).catch(error => {
			if (!this.signal.aborted || error !== this.signal.reason) throw error;
		});
	}
	private async startInitial(cwd: string, startupConfig?: Promise<GuiConfigDocument>): Promise<void> {
		this.catalog.watch();
		const config = await (startupConfig ?? readGuiConfig());
		this.signal.throwIfAborted();
		this.applyGuiConfig(config);
		await withInitialSession(cwd, this.signal, async (manager, takeRemote) => {
			const session = this.register(manager, { type: "session_start", reason: "startup" });
			// 启动期间连接的页面也需要收到项目信任等交互。
			if (!this.initial) this.initial = session;
			for (const client of this.clients) if (!client.selected) void client.select(session, { takeRemote }).catch(error => client.reportError(error));
			try { await session.load(undefined, takeRemote); }
			catch (error) { if (this.initial === session) this.initial = undefined; throw error; }
			this.acceptInitial(session);
		});
	}
	acceptInitial(session: HostSession): void {
		if (this.workspaceRoot || this.closed) return;
		this.initial = session;
		this.startupError = null;
		this.workspaceRoot = session.cwd;
		this.emit({ type: "workspaceRoot", path: session.cwd });
		this.catalog.schedule();
		for (const client of this.clients) if (!client.selected) void client.select(session).catch(error => client.reportError(error));
		if (session.interactive) void session.interactive.dispatch({ action: "refreshModelCatalog" }).catch(error => this.reportError(error));
		if (session.interactive?.runtime.session.settingsManager.notices.pi_sdk_update) {
			void this.track(piUpdateNotice(this.signal)).then(message => {
				this.pendingPiUpdate = message;
				this.deliverPiUpdate();
			});
		}
	}
	// 版本检查可能早于首个页面连接，留给第一个前台窗口显示一次。
	deliverPiUpdate(): void {
		if (!this.pendingPiUpdate) return;
		const client = [...this.clients].find(client => client.focused);
		if (!client) return;
		client.emit({ type: "feedback", tone: "info", message: this.pendingPiUpdate });
		this.pendingPiUpdate = undefined;
	}
	applyGuiConfig(document: GuiConfigDocument): void {
		if (document.state === "ready") {
			const cache = document.value.session_cache;
			if (cache.idle_limit !== this.cache.idle_limit || cache.idle_seconds !== this.cache.idle_seconds) {
				this.cache = cache;
				const scheduled = this.timer !== undefined;
				clearTimeout(this.timer);
				this.timer = undefined;
				if (scheduled) this.scheduleCollection();
			}
		}
		this.emit({ type: "guiConfig", value: document });
	}
	workspaceGit(cwd: string, tree: Worktree): Promise<WorkspaceGit | null> {
		let pending = this.pendingGit.get(cwd);
		if (!pending) {
			pending = readWorkspaceGit(tree, this.signal).finally(() => this.pendingGit.delete(cwd));
			this.pendingGit.set(cwd, pending);
		}
		return pending;
	}
	track<T>(task: Promise<T>): Promise<T> {
		this.tasks.add(task);
		return task.finally(() => this.tasks.delete(task));
	}
	emit(event: ClientEvent): void { for (const client of this.clients) client.emit(event); }
	reportStartupError(error: unknown): void {
		if (this.workspaceRoot) return;
		this.startupError = error instanceof Error ? error.message : String(error);
		this.emit({ type: "startupError", message: this.startupError });
	}
	reportError(error: unknown): void { this.emit({ type: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" }); }
	replay(listener: (event: ClientEvent) => void): void {
		listener({ type: "remoteProtocols", value: availableRemoteProtocols(process.platform).map(p => p.name) });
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
			if (this.closed) return;
			this.emit({ type: "activity", value: this.activity });
			const workspaces = this.catalog.updateUsage();
			if (workspaces) this.emit({ type: "workspaces", value: workspaces });
		});
	}
	register(manager: SessionManager, event: SessionStartEvent = { type: "session_start", reason: "resume" }): HostSession {
		if (this.closed) throw new Error("宿主已关闭。");
		const existing = this.sessions.get(manager.getSessionId());
		if (existing) {
			if (existing.file !== manager.getSessionFile()) throw new Error("会话标识重复，请导入为新会话。");
			return existing;
		}
		const session = new HostSession(manager, this.projectTrust, event,
			(changed) => {
				if (changed) this.activityChanged();
				this.scheduleCollection();
			}, () => this.catalog.schedule(), (value) => this.notifyAttention(value));
		this.assertWorkspaceOpen(session.cwd);
		this.sessions.set(session.id, session);
		this.activityChanged();
		return session;
	}
	newSession(workspace: WorkspaceLocation): HostSession {
		return this.register(createWorkspaceManager(workspace), { type: "session_start", reason: "new" });
	}
	private registeredSession(file: string) {
		return this.sessions.values().find(session => session.file === file);
	}
	async openFile(file: string): Promise<HostSession> {
		file = path.resolve(file);
		const current = () => {
			this.signal.throwIfAborted();
			if (this.deleting.has(file)) throw new Error("会话正在删除。");
			return this.registeredSession(file);
		};
		const existing = current();
		if (existing) return existing;
		if (!(await stat(file)).isFile()) throw new Error("会话路径不是文件。");
		// 读取期间，其他客户端可能已打开或开始删除同一会话。
		return current() ?? this.register(openHistoryManager(file));
	}
	private scheduleCollection(): void {
		if (this.closed || this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.collect().catch((error: unknown) => this.reportError(error));
		}, milliseconds(this.cache.idle_seconds));
		this.timer.unref();
	}
	private async collect(): Promise<void> {
		const cutoff = Date.now() - milliseconds(this.cache.idle_seconds);
		const idle = [...this.sessions.values()].filter((session) => session.lastUsed <= cutoff && session.canRelease)
			.sort((a, b) => b.lastUsed - a.lastUsed);
		for (const session of idle.slice(this.cache.idle_limit)) {
			// 等待其他会话释放后，候选会话可能已经重新使用。
			if (session.lastUsed <= cutoff) await session.release();
		}
		if ([...this.sessions.values()].some((session) => session.needsCollection)) this.scheduleCollection();
	}
	private changeHistory<T>(operation: () => Promise<T>): Promise<T> {
		if (this.closed) return Promise.reject(new Error("宿主已关闭。"));
		return this.track(this.historyQueue(operation));
	}
	rename(file: string, name: string, client: AppClient): Promise<void> {
		return this.changeHistory(async () => {
			let target = this.registeredSession(file);
			if (!target || (!target.interactive && existsSync(file))) {
				await assertWritableHistoryFile(file);
				target = this.registeredSession(file);
			}
			if (target) await target.rename(name, client);
			else openHistoryManager(file).appendSessionInfo(name);
			await this.catalog.refresh();
		});
	}
	private assertWorkspaceOpen(cwd: string) {
		if (cwd === this.removingWorkspace) throw new Error("工作区正在移除。");
	}
	copySession(copy: { cwd: string; write(): SessionManager }, signal: AbortSignal) {
		this.assertWorkspaceOpen(copy.cwd);
		return this.changeHistory(async () => {
			signal.throwIfAborted();
			return copy.write();
		});
	}
	private protectedWorkspaces() {
		const paths = new Set<string>();
		if (this.workspaceRoot) paths.add(this.workspaceRoot);
		for (const client of this.clients) if (client.selected) paths.add(client.selected.cwd);
		for (const session of this.sessions.values()) if (session.activity.state !== "idle") paths.add(session.cwd);
		return paths;
	}
	private assertRemovable(cwd: string) {
		if (this.protectedWorkspaces().has(cwd)) throw new Error("不能移除启动目录、当前工作区或有任务的工作区。");
	}
	async removeWorkspace(cwd: string): Promise<void> {
		this.assertRemovable(cwd);
		await this.changeHistory(async () => {
			const indexed = await readSessionPaths(cwd);
			// 扫描期间其他客户端可能切换工作区。复核后同步预留全部会话，直到删除结束。
			this.assertRemovable(cwd);
			const files = new Set(indexed);
			for (const session of this.sessions.values()) if (session.cwd === cwd) files.add(session.file);
			if (!files.size) throw new Error("工作区已不在列表中。");
			this.removingWorkspace = cwd;
			try { await this.removeFiles(files, { kind: "workspace", indexed }); }
			finally { this.removingWorkspace = undefined; }
		});
	}
	async remove(files: string[], verify?: () => Promise<void>): Promise<void> {
		const navigation: Promise<void>[] = [];
		const normalized = new Set(files.map(file => path.resolve(file)));
		try { await this.changeHistory(() => this.removeFiles(normalized, { kind: "files", navigation, verify })); }
		finally { await Promise.all(navigation); }
	}
	private async replaceDeleted(session: HostSession): Promise<void> {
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
	private async removeFiles(files: Set<string>, target: Removal) {
		const affected = [...this.sessions.values()].filter(session => files.has(session.file));
		try {
			for (const session of affected) session.reserveDeletion();
			for (const file of files) this.deleting.add(file);
			const indexed = target.kind === "workspace" ? target.indexed : await readSessionPaths();
			const plan = await prepareSessionDeletion([...files], new Set(affected.map(session => session.file)), indexed);
			await plan.verify();
			if (target.kind === "files") await target.verify?.();
			for (const session of affected) await session.prepareDeletion();
			const removed = new Set<string>();
			try { await plan.remove((file) => removed.add(file)); }
			finally {
				const deleted = affected.filter((session) => removed.has(session.file));
				for (const session of deleted) { session.deleted(); this.sessions.delete(session.id); }
				if (removed.size) this.emit({ type: "sessionsDeleted", ids: deleted.map((session) => session.id), paths: [...removed] });
				this.activityChanged();
				if (target.kind === "files") {
					for (const session of deleted) target.navigation.push(this.replaceDeleted(session).catch(error => this.reportError(error)));
				}
			}
		} finally {
			for (const file of files) this.deleting.delete(file);
			for (const session of affected) session.cancelDeletion();
			await this.catalog.refresh();
		}
	}
	async dispose(): Promise<void> {
		if (this.closed) return;
		this.lifetime.abort();
		const catalogClosed = this.catalog.dispose();
		clearTimeout(this.timer);
		for (const client of [...this.clients]) client.close();
		const results = await Promise.allSettled([...this.sessions.values()].map((session) => session.close(this.signal.reason)));
		await Promise.allSettled([this.startup, ...this.tasks]);
		results.push(...await Promise.allSettled([catalogClosed, lspManager.reload()]));
		this.sessions.clear();
		const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
		if (errors.length) throw new AggregateError(errors, "宿主资源释放失败。");
	}
}
