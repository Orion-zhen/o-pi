import { AsyncLocalStorage } from "node:async_hooks";
import type { AutoTitleState } from "../../harness/session/auto-title/session.ts";
import { InteractionLifetime, InteractiveSession } from "../interaction/interactive-session.ts";
import { SessionDialogs } from "./dialogs.ts";
import { sessionEntryToContextMessages } from "../../harness/context/messages.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import { lstatSync, statSync } from "node:fs";
import type { SessionStartEvent } from "../../harness/session/events.ts";
import { AttachmentStore } from "../history/attachment-store.ts";
import { SubagentRuns } from "../updates/subagent-runs.ts";
import { TranscriptHistory } from "../history/projection.ts";
import type { OfflineHistory, SessionActivity } from "../../protocol/session-snapshot.ts";
import type { AppHost } from "../app-host.ts";
import { SessionApprovalStore } from "../../harness/tools/approval/rules/store.ts";
import { subscribeSession } from "../updates/subscribe.ts";
import { localSessionStorageKey } from "../../harness/platform/storage/agent-paths.ts";
import { remoteSessionStorageKey } from "../../harness/workspace/remote/session-state/directory.ts";
import type { RemoteWorkspace } from "../../harness/workspace/remote/workspace.ts";
import { remoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import { localWorktree, type Worktree } from "../../harness/workspace/worktree.ts";
import { managerWorkspace, openHistoryManager } from "../../harness/session/history/location.ts";
import { RemoteConnectionError } from "../../harness/runtime/workspace-bindings/connect.ts";
import type { TakeRemoteWorkspace } from "../workspace/open.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { AppClient } from "../client.ts";
import { sessionHandlers } from "./handlers.ts";
import type { ReportKind, SessionControlAction } from "../../protocol/actions.ts";
import type { SessionAction } from "../../protocol/session-actions.ts";
import type { ClientQueryResults, SessionQuery } from "../../protocol/queries.ts";

export type SessionListener = (event: HostEvent) => void;
export type SessionOpen = "retry" | TakeRemoteWorkspace | RemoteConnectionError;

type Loaded = { payloads: AttachmentStore; subagents: SubagentRuns } & (
	| { state: "offline"; value: OfflineHistory }
	| { state: "ready"; interactive: InteractiveSession; dialogs: SessionDialogs; updates: ReturnType<typeof subscribeSession> }
);
type Resources =
	| { state: "unloaded"; manager?: SessionManager }
	| { state: "disconnected"; connectionError: string }
	| { state: "starting"; dialogs: SessionDialogs; lifetime: InteractionLifetime; task: Promise<Loaded> }
	| Loaded
	| { state: "closing"; task: Promise<void> };

function requireInteractive(loaded: Loaded) {
	if (loaded.state === "offline") throw new Error("远程工作区未连接，当前会话只读。");
	return loaded.interactive;
}

/** 逻辑会话长期登记，执行资源可回收。所有占用和准入条件集中在此。 */
export class HostSession {
	readonly id: string;
	private readonly origin = new AsyncLocalStorage<AppClient | undefined>();
	titleGeneration: AutoTitleState;
	readonly cwd: string;
	readonly sdkCwd: string;
	private readonly target: ReturnType<typeof remoteLocation>;
	readonly sessionStorageKey = () => this.target ? remoteSessionStorageKey(this.target) : localSessionStorageKey(this.sdkCwd);
	readonly file: string;
	private resources: Resources;
	private approvalStore = new SessionApprovalStore();
	private listeners = new Map<SessionListener, ReportKind | undefined>();
	private holds = 0;
	private used = Date.now();
	private wasRunning = false;
	private summary: SessionActivity;
	private scopedModels: string[] | undefined;
	private stamp: string | undefined;
	private awaitingMessage: boolean;

	constructor(readonly host: AppHost, manager: SessionManager, private startEvent: SessionStartEvent) {
		this.file = manager.getSessionFile();
		this.resources = { state: "unloaded", manager };
		this.awaitingMessage = startEvent.reason === "startup" || startEvent.reason === "new";
		this.id = manager.getSessionId();
		this.cwd = managerWorkspace(manager);
		this.sdkCwd = manager.getCwd();
		this.target = remoteLocation(this.cwd);
		this.stamp = this.fileStamp();
		const header = manager.getHeader();
		this.summary = { sessionId: this.id, path: this.stamp === undefined ? null : this.file, cwd: this.cwd, title: manager.getSessionName() ?? "", state: "idle", completedAt: 0, modified: header.timestamp };
	}

	readonly refreshHistory = () => this.host.catalog.schedule();
	get requestingClient() { return this.origin.getStore(); }
	private get closed() { return this.host.signal.aborted || this.host.sessions.get(this.id) !== this; }
	get interactive(): InteractiveSession | undefined {
		return this.resources.state === "ready" ? this.resources.interactive : undefined;
	}
	get offline() { return this.resources.state === "offline" ? this.resources : undefined; }
	private get updates() { return this.resources.state === "ready" ? this.resources.updates : undefined; }
	get dialogs() { return "dialogs" in this.resources ? this.resources.dialogs : undefined; }
	private get canReleaseInteractive() {
		const resources = this.resources;
		return resources.state === "ready" && resources.interactive.canRelease && !resources.dialogs.waiting;
	}
	requireDialogs() {
		const dialogs = this.dialogs;
		if (!dialogs) throw new Error("对话框已结束，请刷新当前状态。");
		return dialogs;
	}
	get activity(): SessionActivity { return this.summary; }
	get pending(): boolean { return this.awaitingMessage; }
	submitted(): void {
		if (!this.awaitingMessage) return;
		this.awaitingMessage = false;
		this.host.activityChanged();
	}
	get lastUsed(): number { return this.used; }
	get observed(): boolean { return this.listeners.size > 0; }
	get removing(): boolean { return this.host.isDeleting(this.file); }
	get canDiscard(): boolean {
		if (!this.pending || !this.canRelease || this.resources.state !== "ready") return false;
		return !this.resources.interactive.runtime.session.sessionManager.persistedFile && !lstatSync(this.file, { throwIfNoEntry: false });
	}
	get canRelease(): boolean {
		if (this.closed || this.removing || this.holds || this.observed) return false;
		return this.resources.state === "offline" || this.canReleaseInteractive;
	}
	get needsCollection(): boolean { return (this.resources.state === "ready" || this.resources.state === "offline") && !this.observed; }

	readonly emit = (event: HostEvent) => {
		for (const [listener, report] of this.listeners) {
			if ((event.type === "sessionStats" || event.type === "telemetry") && report !== event.type) continue;
			listener(event);
		}
	};
	get reportKinds() { return new Set(this.listeners.values()); }
	setReport(listener: SessionListener, report: ReportKind | undefined): void {
		if (this.listeners.get(listener) === report) return;
		this.listeners.set(listener, report);
		this.updates?.updateReports();
		this.updates?.reports.replay(listener, report);
	}
	subscribe(listener: SessionListener, report: ReportKind | undefined): () => void {
		this.listeners.set(listener, report);
		this.updates?.updateReports();
		this.touch();
		return () => {
			this.listeners.delete(listener);
			this.updates?.updateReports();
			this.captureFile();
			this.touch();
		};
	}
	replay(listener: SessionListener, report: ReportKind | undefined): void {
		const dialogs = this.dialogs;
		listener({ type: "dialogs", value: dialogs?.list() ?? [] });
		listener({ type: "notices", value: dialogs ? [...dialogs.notices] : [] });
		if (this.updates) return this.updates.replay(listener, report);
		listener(this.offline ? { type: "offlineHistory", value: this.offline.value } : { type: "snapshot", value: null });
	}
	private touch(): void { this.used = Date.now(); this.host.scheduleCollection(); }
	publishSnapshot(): void {
		this.refreshActivity();
		this.updates?.publish();
	}
	private refreshActivity(): void {
		const interactive = this.interactive;
		const running = interactive ? !interactive.idle : false;
		const completedAt = this.wasRunning && !running ? Math.max(Date.now(), this.summary.completedAt + 1) : this.summary.completedAt;
		this.wasRunning = running;
		const title = interactive ? interactive.runtime.session.sessionName ?? "" : this.summary.title;
		const state = this.dialogs?.waiting ? "waiting" : this.resources.state === "starting" ? "loading" : running ? "running" : "idle";
		const titleGeneration = interactive ? this.titleGeneration : undefined;
		const file = interactive?.runtime.session.sessionManager.persistedFile ?? this.summary.path;
		if (file !== this.summary.path || title !== this.summary.title || state !== this.summary.state || completedAt !== this.summary.completedAt || titleGeneration !== this.summary.titleGeneration) {
			this.summary = { ...this.summary, path: file, title, state, completedAt, titleGeneration,
				modified: completedAt !== this.summary.completedAt ? new Date(completedAt).toISOString() : this.summary.modified };
			this.host.activityChanged();
		}
	}

	private readManager() {
		if (!statSync(this.file).isFile()) throw new Error("会话记录不存在。");
		const manager = openHistoryManager(this.file);
		if (managerWorkspace(manager) !== this.cwd || manager.getSessionId() !== this.id) throw new Error("会话文件已被替换，请刷新列表。");
		return manager;
	}

	private loadOffline(manager: SessionManager, connectionError: string): Loaded {
		const payloads = new AttachmentStore();
		const value = { ...new TranscriptHistory(payloads).project(manager), sessionId: this.id, leafId: manager.getLeafId(),
			name: manager.getSessionName() ?? "未命名会话", connectionError };
		this.resources = { state: "offline", value, payloads, subagents: new SubagentRuns(this.sessionStorageKey, payloads) };
		this.stamp = this.fileStamp();
		this.emit({ type: "offlineHistory", value });
		return this.resources;
	}

	async load(client?: AppClient, open?: SessionOpen): Promise<Loaded> {
		this.assertOpen();
		this.touch();
		while (this.resources.state === "closing") {
			await this.resources.task;
			this.assertOpen();
		}
		if (this.resources.state === "starting") return this.resources.task;
		if (this.resources.state === "disconnected") return this.loadOffline(this.readManager(), this.resources.connectionError);
		if (this.resources.state !== "unloaded") return this.resources;
		const manager = this.resources.manager ?? this.readManager();
		if (open instanceof RemoteConnectionError) return this.loadOffline(manager, open.message);
		return this.start(manager, client, typeof open === "function" ? open : undefined);
	}

	private start(manager: SessionManager, client?: AppClient, takeRemote?: TakeRemoteWorkspace): Promise<Loaded> {
		const dialogs = new SessionDialogs(event => { this.emit(event); this.refreshActivity(); }, () => {
			const count = manager.buildContextEntries().reduce((n, entry) => n + sessionEntryToContextMessages(entry).length, 0);
			return count + (this.interactive?.runtime.session.state.streamingMessage ? 1 : 0);
		});
		const lifetime = new InteractionLifetime(() => dialogs.cancel());
		const payloads = new AttachmentStore();
		const subagents = new SubagentRuns(this.sessionStorageKey, payloads);
		this.titleGeneration = undefined;
		const task = this.origin.run(client, () => InteractiveSession.open(manager, {
			event: this.startEvent, trust: this.host.projectTrust, approvalStore: this.approvalStore,
			cachedScope: this.scopedModels, lifetime, target: this.target, takeRemote,
		}, sessionHandlers(this, dialogs, subagents))).then(async interactive => {
			let updates: ReturnType<typeof subscribeSession>;
			try { updates = subscribeSession(this, interactive, dialogs, payloads); }
			catch (error) { await interactive.dispose(); throw error; }
			const loaded = { state: "ready", interactive, dialogs, payloads, subagents, updates } as const;
			// 退出中的启动正常结算，但不重新挂载正在释放的资源。
			if (!this.closed) {
				this.resources = loaded;
				this.startEvent = { type: "session_start", reason: "resume" };
				this.publishSnapshot();
			}
			return loaded;
		}).catch((error: unknown) => {
			if (this.resources.state === "starting") {
				this.resources = this.unloaded(manager);
				this.refreshActivity();
				if (error instanceof RemoteConnectionError && this.summary.path !== null) return this.loadOffline(this.readManager(), error.message);
			}
			throw error;
		});
		this.resources = { state: "starting", dialogs, lifetime, task };
		this.refreshActivity();
		return task;
	}
	dispatch(client: AppClient, action: SessionAction | SessionControlAction) {
		const { resources } = this;
		switch (action.action) {
			case "clearNotices": return this.dialogs?.clearNotices(action.ids);
			case "abort": case "pause": case "cancelLogin":
				if (resources.state === "ready") break;
				if (resources.state === "starting" && action.action === "abort") resources.lifetime.cancel();
				return;
			case "rename":
				if (resources.state === "offline" || resources.state === "disconnected") return this.host.rename(this.file, action.name, client);
				break;
		}
		return this.withInteractive(client, interactive => {
			const task = interactive.dispatch(action);
			return action.action === "prompt" ? task.finally(this.refreshHistory) : task;
		});
	}
	private assertOpen(): void {
		if (this.closed || this.removing) throw new Error("会话已关闭或正在删除。");
	}
	withWorktree<T>(client: AppClient, operation: (tree: Worktree) => Promise<T>): Promise<T> {
		if (!this.target) return operation(localWorktree(this.cwd));
		return this.withRemote(client, operation);
	}
	withRemote<T>(client: AppClient, operation: (workspace: RemoteWorkspace) => Promise<T>): Promise<T> {
		return this.withInteractive(client, ({ remote }) => {
			if (!remote) throw new Error("当前会话不是远程工作区。");
			return operation(remote);
		});
	}
	private async hold<T>(client: AppClient, operation: (loaded: Loaded) => T | Promise<T>): Promise<T> {
		this.holds++;
		try {
			const loaded = await this.load(client);
			return await operation(loaded);
		} finally { this.holds--; this.captureFile(); this.touch(); }
	}
	withInteractive<T>(client: AppClient, operation: (interactive: InteractiveSession) => T | Promise<T>): Promise<T> {
		return this.hold(client, async loaded => {
			const interactive = requireInteractive(loaded);
			try { return await this.origin.run(client, operation, interactive); }
			finally { this.refreshActivity(); }
		});
	}
	query(client: AppClient, query: SessionQuery) {
		return this.hold<ClientQueryResults[SessionQuery["query"]]>(client, loaded => {
			const { payloads, subagents } = loaded;
			switch (query.query) {
				case "subagentTranscript": return subagents.read(query.runId, query.offset, this.interactive?.runtime.session.modelRuntime);
				case "image": return payloads.image(query.id);
				case "toolOutput": return payloads.toolOutput(query.id);
				default: return requireInteractive(loaded).query(query, this.host.exportHtml);
			}
		});
	}
	private fileStamp(): string | undefined {
		const value = statSync(this.file, { throwIfNoEntry: false });
		return value && `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
	}
	private captureFile(): void {
		if (this.canReleaseInteractive) this.stamp = this.fileStamp() ?? this.stamp;
	}
	get needsReconnect() { return this.offline !== undefined || this.interactive?.remote?.disconnected() === true; }

	/** 切换前判定是否复用实例，订阅后当前会话就不再允许回收。 */
	prepareOpen(open?: SessionOpen): Promise<void> | undefined {
		this.assertOpen();
		const { state } = this.resources;
		if ((state === "offline" || state === "disconnected") && (open === "retry" || typeof open === "function")) {
			this.resources = { state: "unloaded" };
			return;
		}
		if (typeof open === "function" && this.interactive?.remote?.disconnected()) {
			if (this.holds || !this.canReleaseInteractive) throw new Error("请先停止或等待当前操作结束，再重新连接远程工作区。");
			return this.unload();
		}
		if (this.canRelease && this.stamp !== this.fileStamp()) return this.release();
	}
	release(): Promise<void> {
		if (!this.canRelease) return Promise.resolve();
		if (this.resources.state !== "offline") return this.unload();
		this.resources = { state: "disconnected", connectionError: this.resources.value.connectionError };
		return Promise.resolve();
	}

	async rename(name: string, client: AppClient): Promise<void> {
		this.assertOpen();
		const { resources } = this;
		if (resources.state === "ready" || resources.state === "starting" || resources.state === "closing")
			return this.withInteractive(client, interactive => interactive.dispatch({ action: "rename", name }));
		if (resources.state === "unloaded" && resources.manager && !resources.manager.persistedFile && !this.fileStamp()) {
			resources.manager.appendSessionInfo(name);
		} else {
			this.readManager().appendSessionInfo(name);
			if (resources.state === "unloaded") delete resources.manager;
		}
		if (resources.state === "offline") {
			this.stamp = this.fileStamp();
			resources.value = { ...resources.value, name };
			this.emit({ type: "offlineHistory", value: resources.value });
		}
		this.summary = { ...this.summary, title: name };
		this.host.activityChanged();
	}
	assertCanDelete(): void {
		this.assertOpen();
		if (this.holds || this.resources.state === "starting" || this.resources.state === "closing" || (this.resources.state === "ready" && !this.canReleaseInteractive))
			throw new Error("请先停止或等待对应会话的操作结束。");
	}
	private unloaded(manager: SessionManager): Resources {
		return manager.persistedFile ? { state: "unloaded" } : { state: "unloaded", manager };
	}

	/** 准入由回收、删除、退出各自检查。这里只负责执行资源的收尾。 */
	unload(reason?: unknown): Promise<void> {
		const resources = this.resources;
		if (resources.state === "closing") return resources.task;
		if (resources.state !== "ready" && resources.state !== "starting") return Promise.resolve();
		if (resources.state === "ready") this.scopedModels = resources.interactive.models.pending;
		else resources.lifetime.close(reason);
		const task = Promise.resolve().then(async () => {
			// 被关闭的启动任务仍向发起方报告错误，启动阶段已自行清理资源。
			const loaded = resources.state === "ready" ? resources : await resources.task.catch(() => undefined);
			if (loaded?.state === "ready") {
				await Promise.all([loaded.updates.dispose(), loaded.interactive.dispose()]);
				this.resources = this.unloaded(loaded.interactive.runtime.session.sessionManager);
			} else this.resources = { state: "unloaded" };
			this.refreshActivity();
		});
		this.resources = { state: "closing", task };
		return task;
	}
}
