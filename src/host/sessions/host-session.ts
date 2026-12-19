import { AsyncLocalStorage } from "node:async_hooks";
import type { AutoTitleState } from "../../harness/session/auto-title/session.ts";
import { InteractionLifetime, InteractiveSession } from "../interaction/interactive-session.ts";
import { SessionDialogs } from "./dialogs.ts";
import { sessionEntryToContextMessages } from "../../harness/context/messages.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import { existsSync, statSync } from "node:fs";
import type { SessionStartEvent } from "../../harness/session/events.ts";
import { AttachmentStore } from "../history/attachment-store.ts";
import { SubagentRuns } from "../updates/subagent-runs.ts";
import { TranscriptHistory } from "../history/projection.ts";
import type { OfflineHistory, SessionActivity } from "../../protocol/session-snapshot.ts";
import type { Attention } from "../../harness/integrations/attention.ts";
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
import type { ClientQueryResults, SessionQuery } from "../../protocol/queries.ts";

export type SessionListener = (event: HostEvent) => void;

type Loaded = { payloads: AttachmentStore; subagents: SubagentRuns } & (
	| { state: "offline"; value: OfflineHistory }
	| { state: "ready"; interactive: InteractiveSession; dialogs: SessionDialogs; updates: ReturnType<typeof subscribeSession> }
);
type Resources =
	| { state: "unloaded"; connectionError?: string }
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
	private manager: SessionManager | undefined;
	private resources: Resources = { state: "unloaded" };
	private approvalStore = new SessionApprovalStore();
	private listeners = new Map<SessionListener, ReportKind | undefined>();
	private holds = 0;
	private closed = false;
	private deleting = false;
	private used = Date.now();
	private wasRunning = false;
	private summary: SessionActivity;
	private scopedModels: string[] | undefined;
	private stamp: string | undefined;
	private awaitingMessage: boolean;

	constructor(manager: SessionManager,
		private projectTrust: Map<string, boolean>,
		private startEvent: SessionStartEvent,
		private notify: (activityChanged: boolean) => void,
		readonly refreshHistory: () => void,
		readonly attention: (event: Attention) => void,
	) {
		this.file = manager.getSessionFile();
		this.manager = manager;
		this.awaitingMessage = startEvent.reason === "startup" || startEvent.reason === "new";
		this.id = manager.getSessionId();
		this.cwd = managerWorkspace(manager);
		this.sdkCwd = manager.getCwd();
		this.target = remoteLocation(this.cwd);
		this.stamp = this.fileStamp();
		const header = manager.getHeader();
		this.summary = { sessionId: this.id, path: this.stamp === undefined ? null : this.file, cwd: this.cwd, title: manager.getSessionName() ?? "", state: "idle", completedAt: 0, modified: header.timestamp };
	}

	get requestingClient() { return this.origin.getStore(); }
	get interactive(): InteractiveSession | undefined {
		return this.resources.state === "ready" ? this.resources.interactive : undefined;
	}
	get offline() { return this.resources.state === "offline" ? this.resources : undefined; }
	private get updates() { return this.resources.state === "ready" ? this.resources.updates : undefined; }
	get dialogs() { return "dialogs" in this.resources ? this.resources.dialogs : undefined; }
	private get canReleaseInteractive() { return this.interactive?.canRelease === true && !this.dialogs?.waiting; }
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
		this.notify(true);
	}
	get lastUsed(): number { return this.used; }
	get observed(): boolean { return this.listeners.size > 0; }
	get removing(): boolean { return this.deleting; }
	get canRelease(): boolean {
		if (this.closed || this.deleting || this.holds || this.observed) return false;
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
	private touch(): void { this.used = Date.now(); this.notify(false); }
	publishSnapshot(): void {
		this.refreshActivity();
		this.updates?.publish();
	}
	private refreshActivity(): void {
		const interactive = this.interactive;
		const running = interactive ? !interactive.idle : false;
		const completedAt = this.wasRunning && !running ? Math.max(Date.now(), this.summary.completedAt + 1) : this.summary.completedAt;
		this.wasRunning = running;
		const title = interactive?.runtime.session.sessionName ?? this.summary.title;
		const state = this.dialogs?.waiting ? "waiting" : this.resources.state === "starting" ? "loading" : running ? "running" : "idle";
		const titleGeneration = interactive ? this.titleGeneration : undefined;
		const file = this.summary.path ?? (existsSync(this.file) ? this.file : null);
		if (file !== this.summary.path || title !== this.summary.title || state !== this.summary.state || completedAt !== this.summary.completedAt || titleGeneration !== this.summary.titleGeneration) {
			this.summary = { ...this.summary, path: file, title, state, completedAt, titleGeneration,
				modified: completedAt !== this.summary.completedAt ? new Date(completedAt).toISOString() : this.summary.modified };
			this.notify(true);
		}
	}

	private readManager() {
		if (!statSync(this.file).isFile()) throw new Error("会话记录不存在。");
		const manager = openHistoryManager(this.file);
		if (managerWorkspace(manager) !== this.cwd || manager.getSessionId() !== this.id) throw new Error("会话文件已被替换，请刷新列表。");
		return manager;
	}

	rememberOffline(connectionError: string): void {
		if (this.resources.state === "unloaded") this.resources = { state: "unloaded", connectionError };
	}

	private loadOffline(connectionError: string): Loaded {
		const manager = this.readManager();
		const payloads = new AttachmentStore();
		const value = { ...new TranscriptHistory(payloads).project(manager), sessionId: this.id, leafId: manager.getLeafId(),
			name: manager.getSessionName() ?? "未命名会话", connectionError };
		this.resources = { state: "offline", value, payloads, subagents: new SubagentRuns(this.sessionStorageKey, payloads) };
		this.stamp = this.fileStamp();
		this.manager = undefined;
		this.emit({ type: "offlineHistory", value });
		return this.resources;
	}

	async load(client?: AppClient, takeRemote?: TakeRemoteWorkspace): Promise<Loaded> {
		this.assertOpen();
		this.touch();
		while (this.resources.state === "closing") {
			await this.resources.task;
			this.assertOpen();
		}
		if (this.resources.state === "starting") return this.resources.task;
		if (this.resources.state !== "unloaded") return this.resources;
		if (this.resources.connectionError !== undefined) return this.loadOffline(this.resources.connectionError);
		return this.start(this.manager ?? this.readManager(), client, takeRemote);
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
			event: this.startEvent, trust: this.projectTrust, approvalStore: this.approvalStore,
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
			lifetime.close();
			if (this.resources.state === "starting") {
				this.resources = { state: "unloaded" };
				this.refreshActivity();
				if (error instanceof RemoteConnectionError && this.summary.path !== null) return this.loadOffline(error.message);
			}
			throw error;
		});
		this.resources = { state: "starting", dialogs, lifetime, task };
		this.refreshActivity();
		return task;
	}
	async control(action: SessionControlAction, client: AppClient): Promise<void> {
		this.assertOpen();
		if (action.action === "clearNotices") return this.dialogs?.clearNotices(action.ids);
		if (this.resources.state === "ready") return this.withInteractive(client, interactive => interactive.dispatch(action));
		if (this.resources.state === "starting" && action.action === "abort") this.resources.lifetime.cancel();
	}
	private assertOpen(): void {
		if (this.closed || this.deleting) throw new Error("会话已关闭或正在删除。");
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
				default: return requireInteractive(loaded).query(query, client.host.exportHtml);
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
	retryOfflineHistory(): void {
		if (this.resources.state === "offline" || this.resources.state === "unloaded") this.resources = { state: "unloaded" };
	}
	prepareReconnect(): Promise<void> | undefined {
		this.retryOfflineHistory();
		if (this.interactive?.remote?.disconnected()) {
			if (this.holds || !this.canReleaseInteractive) throw new Error("请先停止或等待当前操作结束，再重新连接远程工作区。");
			return this.unload();
		}
	}
	refreshCached(): Promise<void> | undefined {
		if (this.canRelease && this.stamp !== this.fileStamp()) return this.release();
	}
	release(): Promise<void> {
		if (!this.canRelease) return Promise.resolve();
		if (this.resources.state !== "offline") return this.unload();
		this.resources = { state: "unloaded", connectionError: this.resources.value.connectionError };
		return Promise.resolve();
	}

	async rename(name: string, client: AppClient): Promise<void> {
		this.assertOpen();
		if (this.resources.state !== "unloaded" && this.resources.state !== "offline")
			return this.withInteractive(client, interactive => interactive.dispatch({ action: "rename", name }));
		if (this.manager && this.stamp === undefined && !existsSync(this.file)) this.manager.appendSessionInfo(name);
		else { this.readManager().appendSessionInfo(name); this.manager = undefined; }
		if (this.resources.state === "offline") {
			this.stamp = this.fileStamp();
			const value = { ...this.resources.value, name };
			this.resources.value = value;
			this.emit({ type: "offlineHistory", value });
		}
		this.summary = { ...this.summary, title: name };
		this.notify(true);
	}
	reserveDeletion(): void {
		this.assertOpen();
		if (this.holds || this.resources.state === "starting" || this.resources.state === "closing" || (this.resources.state === "ready" && !this.canReleaseInteractive))
			throw new Error("请先停止或等待对应会话的操作结束。");
		this.deleting = true;
	}
	cancelDeletion(): void { this.deleting = false; }
	prepareDeletion(): Promise<void> { return this.unload(); }
	deleted(): void { this.closed = true; }
	close(reason?: unknown): Promise<void> {
		this.closed = true;
		return this.unload(reason);
	}

	/** 准入由回收、删除、退出各自检查。这里只负责执行资源的收尾。 */
	private unload(reason?: unknown): Promise<void> {
		const resources = this.resources;
		if (resources.state === "unloaded" || resources.state === "offline") {
			this.resources = { state: "unloaded" };
			return Promise.resolve();
		}
		if (resources.state === "closing") return resources.task;
		const manager = this.manager;
		if (resources.state === "ready") this.scopedModels = resources.interactive.models.pending;
		else resources.lifetime.close(reason);
		const task = Promise.resolve().then(async () => {
			// 被关闭的启动任务仍向发起方报告错误，启动阶段已自行清理资源。
			const loaded = resources.state === "ready" ? resources : await resources.task.catch(() => undefined);
			if (loaded?.state === "ready") await Promise.all([loaded.updates.dispose(), loaded.interactive.dispose()]);
			this.manager = this.stamp !== undefined || existsSync(this.file) ? undefined : manager;
			this.resources = { state: "unloaded" };
			this.refreshActivity();
		});
		this.resources = { state: "closing", task };
		return task;
	}
}
