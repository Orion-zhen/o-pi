import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { existsSync, statSync } from "node:fs";
import type { SessionStartEvent } from "../../../harness/session/events.ts";
import { GuiPayloads } from "../../shared/projection/payloads.ts";
import { GuiSubagentRuns } from "../projection/subagent-runs.ts";
import { GuiHistory } from "../../shared/projection/history.ts";
import type { GuiOfflineHistory, GuiSessionActivity } from "../../shared/protocol/state.ts";
import type { Attention } from "../../../harness/integrations/attention.ts";
import { SessionApprovalStore } from "../../../harness/tools/approval/rules/store.ts";
import { GuiExecution } from "./execution.ts";
import { localSessionStorageKey } from "../../../harness/platform/storage/agent-paths.ts";
import { remoteSessionStorageKey } from "../../../harness/workspace/remote/session-state/directory.ts";
import { remoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import { localWorktree, type Worktree } from "../workspace/worktree.ts";
import { managerWorkspace, openHistoryManager, RemoteConnectionError, type TakeRemoteWorkspace } from "../../../harness/runtime/workspace-bindings/location.ts";
import { GuiExecutionContext, type SessionClient } from "./execution-context.ts";
import type { SessionControlAction } from "../../shared/protocol/actions.ts";
import type { GuiQueryResults, SessionQuery } from "../../shared/protocol/queries.ts";

type Loaded =
	| { state: "offline"; value: GuiOfflineHistory; payloads: GuiPayloads; subagents: GuiSubagentRuns }
	| { state: "ready"; execution: GuiExecution };
type Resources =
	| { state: "unloaded"; connectionError?: string }
	| { state: "starting"; context: GuiExecutionContext; task: Promise<Loaded> }
	| Loaded
	| { state: "closing"; task: Promise<void> };

function requireExecution(loaded: Loaded) {
	if (loaded.state === "offline") throw new Error("远程工作区未连接，当前会话只读。");
	return loaded.execution;
}

/** 逻辑会话长期登记，执行资源可回收。所有占用和准入条件集中在此。 */
export class GuiSession {
	readonly id: string;
	readonly cwd: string;
	readonly sdkCwd: string;
	private readonly target: ReturnType<typeof remoteLocation>;
	private readonly sessionStorageKey = () => this.target ? remoteSessionStorageKey(this.target) : localSessionStorageKey(this.sdkCwd);
	readonly file: string;
	private manager: SessionManager | undefined;
	private resources: Resources = { state: "unloaded" };
	private approvalStore = new SessionApprovalStore();
	private listeners = new Set<SessionClient>();
	private holds = 0;
	private closed = false;
	private deleting = false;
	private used = Date.now();
	private wasRunning = false;
	private summary: GuiSessionActivity;
	private scopedModels: string[] | undefined;
	private stamp: string | undefined;
	private awaitingMessage: boolean;

	constructor(manager: SessionManager,
		private projectTrust: Map<string, boolean>,
		private startEvent: SessionStartEvent,
		private notify: (activityChanged: boolean) => void,
		private refreshHistory: () => void,
		private attention: (event: Attention) => void,
	) {
		this.file = manager.getSessionFile();
		this.manager = manager;
		this.awaitingMessage = (startEvent.reason === "startup" || startEvent.reason === "new")
			&& !manager.getEntries().some((entry) => entry.type === "message");
		this.id = manager.getSessionId();
		this.cwd = managerWorkspace(manager);
		this.sdkCwd = manager.getCwd();
		this.target = remoteLocation(this.cwd);
		this.stamp = this.fileStamp();
		const header = manager.getHeader();
		this.summary = { sessionId: this.id, path: this.stamp === undefined ? null : this.file, cwd: this.cwd, title: manager.getSessionName() ?? "", state: "idle", completedAt: 0, modified: header.timestamp };
	}

	get execution(): GuiExecution | undefined {
		return this.resources.state === "ready" ? this.resources.execution : undefined;
	}
	get offline() { return this.resources.state === "offline" ? this.resources : undefined; }
	get dialogs() { return this.resources.state === "starting" ? this.resources.context.dialogs : this.execution?.dialogs; }
	get activity(): GuiSessionActivity { return this.summary; }
	get pending(): boolean { return this.awaitingMessage; }
	private submitted(): void {
		if (!this.awaitingMessage) return;
		this.awaitingMessage = false;
		this.notify(true);
	}
	get lastUsed(): number { return this.used; }
	get observed(): boolean { return this.listeners.size > 0; }
	get removing(): boolean { return this.deleting; }
	get canRelease(): boolean {
		return !this.closed && !this.deleting && !this.observed && !this.holds
			&& (this.resources.state === "offline" || this.resources.state === "ready" && this.resources.execution.canRelease);
	}
	get needsCollection(): boolean { return (this.resources.state === "ready" || this.resources.state === "offline") && !this.observed; }

	subscribe(listener: SessionClient): () => void {
		this.listeners.add(listener);
		this.execution?.observe(true);
		this.touch();
		return () => {
			this.listeners.delete(listener);
			if (!this.observed) this.execution?.observe(false);
			this.captureFile();
			this.touch();
		};
	}
	replay(listener: SessionClient): void {
		const dialogs = this.dialogs;
		listener({ type: "dialogs", value: dialogs?.list() ?? [] });
		listener({ type: "notices", value: dialogs ? [...dialogs.notices] : [] });
		if (this.execution) return this.execution.replay(listener);
		listener(this.offline ? { type: "offlineHistory", value: this.offline.value } : { type: "snapshot", value: null });
	}
	private touch(): void { this.used = Date.now(); this.notify(false); }
	private changed(): void {
		const execution = this.execution;
		const running = execution?.running ?? false;
		const completedAt = this.wasRunning && !running ? Math.max(Date.now(), this.summary.completedAt + 1) : this.summary.completedAt;
		this.wasRunning = running;
		const title = execution?.runtime.session.sessionName ?? this.summary.title;
		const state = this.dialogs?.list().length ? "waiting" : this.resources.state === "starting" ? "loading" : running ? "running" : "idle";
		const titleGeneration = execution?.titleGeneration;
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
		const payloads = new GuiPayloads();
		const value = { ...new GuiHistory(payloads).project(manager), sessionId: this.id, leafId: manager.getLeafId(),
			name: manager.getSessionName() ?? "未命名会话", connectionError };
		this.resources = { state: "offline", value, payloads, subagents: new GuiSubagentRuns(this.sessionStorageKey, payloads) };
		this.stamp = this.fileStamp();
		this.manager = undefined;
		for (const listener of this.listeners) listener({ type: "offlineHistory", value });
		return this.resources;
	}

	async ensure(client?: SessionClient, takeRemote?: TakeRemoteWorkspace): Promise<Loaded> {
		this.assertOpen();
		this.touch();
		while (this.resources.state === "closing") {
			await this.resources.task;
			this.assertOpen();
		}
		if (this.resources.state === "starting") return this.resources.task;
		if (this.resources.state !== "unloaded") return this.resources;
		if (this.resources.connectionError !== undefined) return this.loadOffline(this.resources.connectionError);
		const context = new GuiExecutionContext(this.manager ?? this.readManager(), this.sessionStorageKey, (event) => {
			if (event.type === "notification") { this.attention(event.value); return; }
			for (const listener of this.listeners) listener(event);
		}, () => this.changed(), this.refreshHistory, () => this.submitted());
		const initialize = async () => {
			const execution = await GuiExecution.create(context, client, {
				event: this.startEvent, trust: this.projectTrust, approvalStore: this.approvalStore,
				cachedScope: this.scopedModels, lifetime: context.lifetime, takeRemote,
			});
			const loaded = { state: "ready", execution } as const;
			// 退出中的启动正常结算，但不重新挂载正在释放的资源。
			if (!this.closed) {
				this.resources = loaded;
				this.startEvent = { type: "session_start", reason: "resume" };
				execution.observe(this.observed);
				execution.publish();
			}
			return loaded;
		};
		const task = initialize().catch((error: unknown) => {
			context.lifetime.close();
			if (this.resources.state === "starting") {
				this.resources = { state: "unloaded" };
				this.changed();
				if (error instanceof RemoteConnectionError && this.summary.path !== null) return this.loadOffline(error.message);
			}
			throw error;
		});
		this.resources = { state: "starting", context, task };
		this.changed();
		return task;
	}
	async control(action: SessionControlAction, client: SessionClient): Promise<void> {
		this.assertOpen();
		if (action.action === "clearNotices") return this.dialogs?.clearNotices(action.ids);
		if (this.resources.state === "ready") return this.use(client, execution => execution.dispatch(action));
		if (this.resources.state === "starting" && action.action === "abort") this.resources.context.lifetime.cancel();
	}
	private assertOpen(): void {
		if (this.closed || this.deleting) throw new Error("会话已关闭或正在删除。");
	}
	withWorktree<T>(client: SessionClient, operation: (tree: Worktree) => Promise<T>): Promise<T> {
		if (!this.target) return operation(localWorktree(this.cwd));
		return this.use(client, execution => operation(execution.tree));
	}
	private async hold<T>(client: SessionClient, operation: (loaded: Loaded) => T | Promise<T>): Promise<T> {
		this.holds++;
		try {
			const loaded = await this.ensure(client);
			return await operation(loaded);
		} finally { this.holds--; this.captureFile(); this.touch(); }
	}
	use<T>(client: SessionClient, operation: (execution: GuiExecution) => T | Promise<T>): Promise<T> {
		return this.hold(client, loaded => {
			const execution = requireExecution(loaded);
			return execution.context.origin.run(client, operation, execution);
		});
	}
	query(client: SessionClient, query: SessionQuery) {
		return this.hold<GuiQueryResults[SessionQuery["query"]]>(client, loaded => {
			const { payloads, subagents } = loaded.state === "ready" ? loaded.execution.context : loaded;
			switch (query.query) {
				case "subagentTranscript": return subagents.read(query.runId, query.offset);
				case "image": return payloads.image(query.id);
				case "toolOutput": return payloads.toolOutput(query.id);
				default: return requireExecution(loaded).query(query);
			}
		});
	}
	private fileStamp(): string | undefined {
		const value = statSync(this.file, { throwIfNoEntry: false });
		return value && `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
	}
	private captureFile(): void {
		if (this.execution?.canRelease) this.stamp = this.fileStamp() ?? this.stamp;
	}
	retryOfflineHistory(): void {
		if (this.resources.state === "offline" || this.resources.state === "unloaded") this.resources = { state: "unloaded" };
	}
	prepareReconnect(): Promise<void> | undefined {
		this.retryOfflineHistory();
		if (this.execution?.remote?.disconnected()) {
			if (this.holds || !this.execution.canRelease) throw new Error("请先停止或等待当前操作结束，再重新连接远程工作区。");
			return this.finish();
		}
	}
	refreshCached(): Promise<void> | undefined {
		if (this.canRelease && this.stamp !== this.fileStamp()) return this.release();
	}
	release(): Promise<void> {
		if (!this.canRelease) return Promise.resolve();
		if (this.resources.state !== "offline") return this.finish();
		this.resources = { state: "unloaded", connectionError: this.resources.value.connectionError };
		return Promise.resolve();
	}

	async rename(name: string, client: SessionClient): Promise<void> {
		this.assertOpen();
		if (this.resources.state !== "unloaded" && this.resources.state !== "offline")
			return this.use(client, execution => execution.dispatch({ action: "rename", name }));
		if (this.manager && this.stamp === undefined && !existsSync(this.file)) this.manager.appendSessionInfo(name);
		else { this.readManager().appendSessionInfo(name); this.manager = undefined; }
		if (this.resources.state === "offline") {
			this.stamp = this.fileStamp();
			const value = { ...this.resources.value, name };
			this.resources.value = value;
			for (const listener of this.listeners) listener({ type: "offlineHistory", value });
		}
		this.summary = { ...this.summary, title: name };
		this.notify(true);
	}
	reserveDeletion(): void {
		this.assertOpen();
		if (this.holds || this.resources.state === "starting" || this.resources.state === "closing" || this.resources.state === "ready" && !this.resources.execution.canRelease)
			throw new Error("请先停止或等待对应会话的操作结束。");
		this.deleting = true;
	}
	cancelDeletion(): void { this.deleting = false; }
	prepareDeletion(): Promise<void> { return this.finish(); }
	deleted(): void { this.closed = true; }
	close(reason?: unknown): Promise<void> {
		this.closed = true;
		return this.finish(reason);
	}

	/** 准入由回收、删除、退出各自检查。这里只负责执行资源的收尾。 */
	private finish(reason?: unknown): Promise<void> {
		const resources = this.resources;
		if (resources.state === "unloaded" || resources.state === "offline") {
			this.resources = { state: "unloaded" };
			return Promise.resolve();
		}
		if (resources.state === "closing") return resources.task;
		const manager = this.manager;
		if (resources.state === "ready") this.scopedModels = resources.execution.interactive.models.pending;
		else resources.context.lifetime.close(reason);
		const task = Promise.resolve().then(async () => {
			// 被关闭的启动任务仍向发起方报告错误，启动阶段已自行清理资源。
			const loaded = resources.state === "ready" ? resources : await resources.task.catch(() => undefined);
			if (loaded?.state === "ready") await loaded.execution.dispose();
			this.manager = this.stamp !== undefined || existsSync(this.file) ? undefined : manager;
			this.resources = { state: "unloaded" };
			this.changed();
		});
		this.resources = { state: "closing", task };
		return task;
	}
}
