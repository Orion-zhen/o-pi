import { existsSync, statSync } from "node:fs";
import type { SessionManager, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import { GuiPayloads } from "../projection/payloads.ts";
import { GuiSubagentRuns } from "../projection/subagent-runs.ts";
import { GuiHistory } from "../projection/history.ts";
import type { GuiOfflineHistory, GuiSessionActivity } from "../../shared/protocol/state.ts";
import type { Attention } from "../../../harness/notification/attention.ts";
import { SessionApprovalStore } from "../../../harness/approval/rules/store.ts";
import { GuiExecution, type SessionClient } from "./execution.ts";
import { localSessionStorageKey } from "../../../harness/storage/sdk-paths.ts";
import { remoteSessionStorageKey } from "../../../harness/remote-workspaces/session-state/directory.ts";
import { remoteLocation } from "../../../harness/remote-workspaces/connections/target.ts";
import { localWorktree, type Worktree } from "../workspace/worktree.ts";
import { connectWorkspace, managerWorkspace, openHistoryManager, RemoteConnectionError, type TakeRemoteWorkspace } from "../workspace/location.ts";
import { GuiExecutionContext } from "./execution-context.ts";
import type { SessionControlAction } from "../../shared/protocol/actions.ts";

type Listener = (event: GuiHostEvent) => void;
type Resources =
	| { state: "unloaded"; connectionError?: string }
	| { state: "starting"; context: GuiExecutionContext; task: Promise<GuiExecution | undefined> }
	| { state: "offline"; value: GuiOfflineHistory; payloads: GuiPayloads; runs: GuiSubagentRuns }
	| { state: "ready"; execution: GuiExecution }
	| { state: "closing"; task: Promise<void> };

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
	private listeners = new Set<Listener>();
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
		const file = manager.getSessionFile();
		if (!file) throw new Error("GUI 会话必须有持久化路径。");
		this.file = file;
		this.manager = manager;
		this.awaitingMessage = (startEvent.reason === "startup" || startEvent.reason === "new")
			&& !manager.getEntries().some((entry) => entry.type === "message");
		this.id = manager.getSessionId();
		this.cwd = managerWorkspace(manager);
		this.sdkCwd = manager.getCwd();
		this.target = remoteLocation(this.cwd);
		this.stamp = this.fileStamp();
		const header = manager.getHeader();
		if (!header) throw new Error("会话头不存在。");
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

	subscribe(listener: Listener): () => void {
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
	replay(listener: Listener): void {
		if (this.execution) this.execution.replay(listener);
		else {
			listener({ type: "dialogs", value: this.dialogs?.list() ?? [] });
			listener({ type: "notices", value: this.resources.state === "starting" ? [...this.resources.context.dialogs.notices] : [] });
			listener(this.offline ? { type: "offlineHistory", value: this.offline.value } : { type: "snapshot", value: null });
		}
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

	showOffline(connectionError: string): void {
		if (this.resources.state !== "unloaded") return;
		const manager = this.readManager();
		const payloads = new GuiPayloads();
		const value = { ...new GuiHistory(payloads).project(manager), sessionId: this.id, leafId: manager.getLeafId(),
			name: manager.getSessionName() ?? "未命名会话", connectionError };
		this.resources = { state: "offline", value, payloads, runs: new GuiSubagentRuns(this.sessionStorageKey, payloads) };
		this.stamp = this.fileStamp();
		this.manager = undefined;
		for (const listener of this.listeners) listener({ type: "offlineHistory", value });
	}

	async ensure(client?: SessionClient, takeRemote?: TakeRemoteWorkspace): Promise<GuiExecution | undefined> {
		this.assertOpen();
		this.touch();
		if (this.resources.state === "closing") {
			await this.resources.task;
			this.assertOpen();
		}
		if (this.resources.state === "starting") return this.resources.task;
		if (this.resources.state === "offline") return undefined;
		if (this.resources.state === "ready") return this.resources.execution;
		if (this.resources.state === "unloaded" && this.resources.connectionError !== undefined) {
			this.showOffline(this.resources.connectionError);
			return undefined;
		}
		const context = new GuiExecutionContext(this.id, this.sessionStorageKey, (event) => {
			if (event.type === "notification") { this.attention(event.value); return; }
			for (const listener of this.listeners) listener(event);
		}, () => this.changed(), this.refreshHistory, () => this.submitted());
		const initialize = async () => {
			const manager = this.manager ?? this.readManager();
			const remote = takeRemote?.() ?? (this.target && await connectWorkspace(this.target, context.commandController.signal));
			if (remote && remote.root !== this.target?.path) { await remote.dispose(); throw new Error("远程工作区路径已变化，请重新连接。"); }
			const execution = await GuiExecution.create(context, manager, this.cwd, { approvalStore: this.approvalStore, trust: this.projectTrust }, client, { event: this.startEvent, models: this.scopedModels }, remote);
			// 退出中的启动正常结算，但不重新挂载正在释放的资源。
			if (!this.closed) {
				this.resources = { state: "ready", execution };
				this.startEvent = { type: "session_start", reason: "resume" };
				execution.observe(this.observed);
				execution.publish();
			}
			return execution;
		};
		const task = initialize().catch(async (error: unknown) => {
			context.close();
			await context.reports.dispose();
			if (this.resources.state === "starting") {
				this.resources = { state: "unloaded" };
				this.changed();
				if (error instanceof RemoteConnectionError && this.summary.path !== null) {
					this.showOffline(error.message);
					return undefined;
				}
			}
			throw error;
		});
		this.resources = { state: "starting", context, task };
		this.changed();
		return task;
	}
	async control(action: SessionControlAction, client: SessionClient): Promise<void> {
		this.assertOpen();
		if (this.resources.state === "ready") return this.use(client, (execution) => execution.dispatch(action, client));
		if (action.action === "clearNotices") this.dialogs?.clearNotices(action.ids);
		else if (this.resources.state === "starting" && action.action === "abort") this.resources.context.cancel();
	}
	private assertOpen(): void {
		if (this.closed || this.deleting) throw new Error("会话已关闭或正在删除。");
	}
	withWorktree<T>(client: SessionClient, operation: (tree: Worktree) => Promise<T>): Promise<T> {
		if (!this.target) return operation(localWorktree(this.cwd));
		return this.use(client, execution => operation(execution.tree));
	}
	async use<T>(client: SessionClient, operation: (execution: GuiExecution) => Promise<T>): Promise<T> {
		this.holds++;
		try {
			const execution = await this.ensure(client);
			if (!execution) throw new Error("远程工作区未连接，当前会话只读。");
			return await operation(execution);
		}
		finally { this.holds--; this.captureFile(); this.touch(); }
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

	async rename(name: string, client: SessionClient, renameFile: () => Promise<void>): Promise<void> {
		this.assertOpen();
		if (this.resources.state !== "unloaded" && this.resources.state !== "offline") await this.use(client, (execution) => execution.dispatch({ action: "rename", name }, client));
		else {
			if (this.manager && this.stamp === undefined && !existsSync(this.file)) this.manager.appendSessionInfo(name);
			else { await renameFile(); this.manager = undefined; }
			if (this.resources.state === "offline") {
				this.stamp = this.fileStamp();
				const value = { ...this.resources.value, name };
				this.resources.value = value;
				for (const listener of this.listeners) listener({ type: "offlineHistory", value });
			}
			this.summary = { ...this.summary, title: name };
			this.notify(true);
		}
	}
	reserveDeletion(): void {
		this.assertOpen();
		if (this.holds || this.resources.state === "starting" || this.resources.state === "closing" || this.resources.state === "ready" && !this.resources.execution.canRelease)
			throw new Error("请先停止或等待对应会话的操作结束。");
		this.deleting = true;
	}
	cancelDeletion(): void { this.deleting = false; }
	async confirmDeletion(): Promise<boolean> {
		if (!this.observed || !this.execution) return true;
		const result = await this.execution.runtime.session.extensionRunner.emit({ type: "session_before_switch", reason: "new" });
		return !result?.cancel;
	}
	prepareDeletion(): Promise<void> { return this.finish(); }
	deleted(): void { this.closed = true; }
	close(): Promise<void> {
		this.closed = true;
		return this.finish();
	}

	/** 准入由回收、删除、退出各自检查。这里只负责执行资源的收尾。 */
	private finish(): Promise<void> {
		const resources = this.resources;
		if (resources.state === "unloaded" || resources.state === "offline") {
			this.resources = { state: "unloaded" };
			return Promise.resolve();
		}
		if (resources.state === "closing") return resources.task;
		const manager = resources.state === "ready" ? resources.execution.runtime.session.sessionManager : this.manager;
		if (resources.state === "ready") this.scopedModels = resources.execution.modelScope.patterns(resources.execution.runtime);
		else resources.context.close();
		const task = Promise.resolve().then(async () => {
			// 被关闭的启动任务仍向发起方报告错误，启动阶段已自行清理资源。
			const execution = resources.state === "ready" ? resources.execution : await resources.task.catch(() => undefined);
			await execution?.dispose();
			this.manager = this.stamp !== undefined || existsSync(this.file) ? undefined : manager;
			this.resources = { state: "unloaded" };
			this.changed();
		});
		this.resources = { state: "closing", task };
		return task;
	}
}
