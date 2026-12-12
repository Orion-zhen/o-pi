import type { WorkspaceSession } from "../../../harness/session/workspace-session.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import type { SessionStartEvent } from "../../../harness/session/events.ts";
import { UserHistoryStore, buildInitialHistory, normalizeHistoryText } from "../../../harness/platform/storage/user-history.ts";
import type { GuiAction, GuiActionResult, SessionAction, SessionMutation } from "../../shared/protocol/actions.ts";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import type { SessionQuery, GuiQueryResults } from "../../shared/protocol/queries.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import type { SessionApprovalStore } from "../../../harness/tools/approval/rules/store.ts";
import { GuiExecutionContext } from "./execution-context.ts";
import { createGuiRuntime, sessionCommandSource, type GuiRuntime } from "./runtime.ts";
import { exportSession, readSettingsFile, saveCompactionTokens, saveSettingsFile } from "./files.ts";
import { decodeGuiAction } from "../request.ts";
import { runLogin } from "./login.ts";
import { completeCommand, listCommands, rejectsAttachments, runBuiltin } from "./commands.ts";
import { openView, consumeUsageCredit } from "./views.ts";
import { sessionStatus } from "../projection/snapshot.ts";
import { defaultAvailableModel } from "../../../harness/models/selection/session.ts";
import { persistDefaultModel } from "./models.ts";
import { GuiTranscript } from "../projection/transcript.ts";
import { setCodexSpeed } from "../../../harness/models/codex-speed/state.ts";
import { heicHints } from "../../../harness/platform/media/heic/types.ts";
import { localWorktree, type Worktree } from "../workspace/worktree.ts";
import type { RemoteWorkspace } from "../../../harness/workspace/remote/workspace.ts";

type NavigationResult = Promise<{ cancelled: boolean }>;
export interface SessionClient {
	newSession(options?: { parentSession?: string; setup?(manager: SessionManager): Promise<void>; withSession?: WithSession }): NavigationResult;
	fork(id: string, options?: { position?: "before" | "at"; withSession?: WithSession }): NavigationResult;
	switchSession(file: string, options?: { withSession?: WithSession }): NavigationResult;
	emit(event: GuiHostEvent): void;
	readDraft(): string;
	writeDraft(text: string): void;
}
export type WithSession = (ctx: Pick<SessionClient, "switchSession"> & { sessionManager: SessionManager; ui: ReturnType<GuiExecutionContext["dialogs"]["context"]> }) => Promise<void>;
type ExecutionResult<A extends SessionAction = SessionAction> = A extends { action: "prompt" } ? GuiAction | void : GuiActionResult<A>;
type Listener = (event: GuiHostEvent) => void;
const liveMutations = new Set<SessionMutation["action"]>([
	"model", "thinking", "codexSpeed", "scopeModels", "persistModels", "persistDefaultModel",
	"tool", "toolPreset", "mcpServers", "persistTools", "label", "rename",
]);

/** 可整体释放的会话执行资源。导航和会话身份由 GuiSession 持有。 */
export class GuiExecution {
	private history = new UserHistoryStore();
	private historyTexts: string[] = [];
	private historyWarned = false;
	private observed = false;
	private unsubscribe: (() => void) | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private changing = false;
	private preparing = 0;
	private transcript: GuiTranscript;
	private commands;
	private bashCommand: string | null = null;
	private bashOutput = "";
	private disposed = false;
	private tasks = new Set<Promise<unknown>>();
	private catalogRefresh: Promise<void> | undefined;
	private loginController: AbortController | undefined;
	private mcpLogin: Promise<void> | undefined;
	readonly dialogs;
	readonly usageService;
	readonly modelScope;

	private reloadingTools: ReturnType<WorkspaceSession["selection"]["snapshot"]> | undefined;
	readonly tree: Worktree;
	private constructor(readonly runtime: GuiRuntime, private context: GuiExecutionContext,
		readonly cwd: string, readonly remote: RemoteWorkspace | undefined,
		manager: SessionManager) {
		this.commands = sessionCommandSource(runtime);
		this.transcript = new GuiTranscript(manager, context.payloads);
		this.dialogs = context.dialogs;
		this.usageService = context.usageService;
		this.modelScope = context.modelScope;
		context.tail = () => runtime.session.messages.length + (runtime.session.state.streamingMessage ? 1 : 0);
		context.publish = () => this.schedule();
		this.tree = remote ?? localWorktree(cwd);
		if (remote) void remote.closed.then(() => {
			if (this.disposed) return;
			this.dialogs.notify(`${remote.label} 已断开。重试命令或写入前，请先检查远端结果。`, "error");
			this.schedule();
		});
	}
	get titleGeneration() { return this.context.titleGeneration; }
	get idle(): boolean {
		return (this.runtime.session.isIdle && !this.runtime.session.bash.isBashRunning)
			&& !this.loginController && this.preparing === 0;
	}
	get canRelease(): boolean {
		return !this.changing && this.idle && this.tasks.size === 0 && this.dialogs.list().length === 0
			&& this.runtime.session.input.getSteeringMessages().length === 0 && this.runtime.session.input.getFollowUpMessages().length === 0;
	}
	get running(): boolean { return !this.idle; }

	emit(event: GuiHostEvent): void { this.context.emit(event); }
	observe(value: boolean): void {
		if (value === this.observed) return;
		this.observed = value;
		if (value) this.scheduleReports(); else this.context.reports.invalidate();
	}

	replay(listener: Listener): void {
		listener({ type: "dialogs", value: this.dialogs.list() });
		listener({ type: "notices", value: [...this.dialogs.notices] });
		listener({ type: "snapshot", value: this.snapshot() });
		this.context.reports.replay(listener);
	}

	private track<T>(task: Promise<T>): Promise<T> {
		this.tasks.add(task);
		return task.finally(() => { this.tasks.delete(task); this.context.changed(); });
	}

	static create(context: GuiExecutionContext, manager: SessionManager, cwd: string,
		permissions: { approvalStore: SessionApprovalStore; trust: Map<string, boolean> },
		client: SessionClient | undefined, initial: { event: SessionStartEvent; models: string[] | undefined }, remote: RemoteWorkspace | undefined): Promise<GuiExecution> {
		const initialize = async () => {
			const runtime = await createGuiRuntime({
				remote, trust: permissions.trust,
				dialogs: context.dialogs,
				emit: (event) => context.emit(event),
				modelServices: context.modelServices,
				toolsChanged: () => context.publish(),
				observeSubagent: context.subagents.observe,
				reports: context.reports, usageService: context.usageService,
				approvalStore: permissions.approvalStore,
				title: { bind: generate => { context.autoTitle = generate; }, changed: state => { context.titleGeneration = state; context.publish(); } },
				signal: context.lifetime.signal,
			}, manager, initial.event, initial.models, context.modelScope).catch(async error => { await remote?.dispose(); throw error; });
			const execution = new GuiExecution(runtime, context, cwd, remote, manager);
			try {
				if (!context.lifetime.signal.aborted) await execution.bindSession();
				return execution;
			} catch (error) { await execution.dispose(); throw error; }
		};
		return client ? context.origin.run(client, initialize) : initialize();
	}

	private async bindSession(): Promise<void> {
		const runtime = this.runtime;
		const session = runtime.session;
		const records = await this.history.load(runtime.cwd).catch((error: unknown) => this.historyError(error));
		if (records) {
			const messages = session.messages.flatMap((message) => message.role === "user" ? [{
				timestamp: message.timestamp,
				text: typeof message.content === "string" ? message.content : message.content
					.filter((content) => content.type === "text").map((content) => content.text).join("\n"),
			}] : []);
			this.historyTexts = buildInitialHistory(records, messages, session.sessionId);
		}
		this.unsubscribe = session.subscribe((event) => {
			if (event.type === "cache_warming_changed") return this.context.reports.refreshStats();
			if (event.type === "message_start" && event.message.role === "user") this.context.submitted();
			if (event.type === "tool_execution_end") this.dialogs.finishSudo(event.toolCallId);
			if (event.type === "message_start" || event.type === "message_end" || event.type === "message_update"
				|| event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
				const appendOnly = this.transcript.accept(event);
				if (appendOnly !== undefined) {
					if (this.observed) this.emit(this.transcript.streamEvent(appendOnly));
					return;
				}
			}
			if (event.type === "agent_end" || event.type === "session_info_changed") this.context.refreshSessions();
			this.schedule();
		});
		await session.start();
		this.context.refreshSessions();
	}


	private snapshot(): GuiSnapshot {
		const remoteDisconnected = this.remote?.disconnected() === true;
		return {
			...sessionStatus(this.runtime), ...this.transcript.snapshot(), ...(this.reloadingTools ?? this.runtime.session.selection.snapshot()), cwd: this.cwd,
			commands: listCommands(this.commands), running: !this.runtime.session.isIdle || this.runtime.session.bash.isBashRunning || this.preparing > 0,
			titleGeneration: this.titleGeneration ?? null,
			scopedModels: this.modelScope.ids,
			modelScopeChanged: this.modelScope.hasDefaultChanges(),
			modelServicesRevision: this.context.modelServices.revision,
			remoteDisconnected, canSubmit: !this.changing && !remoteDisconnected,
			canChangeSession: !this.changing && this.idle,
			commandRunning: this.preparing > 0,
			history: this.historyTexts, bashCommand: this.bashCommand, bashOutput: this.bashOutput,
		};
	}
	private schedule(): void {
		if (!this.timer && !this.disposed) this.timer = setTimeout(() => { this.timer = undefined; this.publish(); }, 0);
	}
	private scheduleReports(): void {
		if (!this.disposed && !this.changing && this.observed)
			this.context.reports.schedule(this.runtime.session, this.transcript.liveToolCount);
	}
	publish(): void {
		if (this.disposed) return;
		this.context.changed();
		if (this.observed) {
			this.emit({ type: "snapshot", value: this.snapshot() });
			this.scheduleReports();
		}
	}

	// 启动和打开模型面板共享刷新。登录后的凭据已变化，必须单独刷新该服务。
	refreshModelCatalog(): Promise<void> {
		if (process.env.PI_OFFLINE !== undefined) return Promise.resolve();
		return this.catalogRefresh ??= this.track(this.refreshCatalog()).finally(() => { this.catalogRefresh = undefined; });
	}

	private updateModelScope(): void {
		const { scope, defaultScope } = this.runtime.resolveScopes();
		this.modelScope.initialize(scope, defaultScope);
	}

	private async refreshCatalog(provider?: string, loginSignal?: AbortSignal): Promise<void> {
		const signal = AbortSignal.any([this.context.lifetime.signal, AbortSignal.timeout(15_000), ...(loginSignal ? [loginSignal] : [])]);
		const { aborted, errors } = await this.runtime.services.modelRuntime.refresh({
			signal, ...(provider && { providers: [provider], force: true }),
		});
		if (aborted) return;
		this.updateModelScope();
		this.publish();
		if (errors.size) this.dialogs.notify(`模型列表刷新失败，已使用缓存: ${[...errors.keys()].join(", ")}`, "warning");
	}

	private async afterLogin(provider: string, signal: AbortSignal): Promise<void> {
		this.updateModelScope();
		if (process.env.PI_OFFLINE === undefined) await this.refreshCatalog(provider, signal);
		signal.throwIfAborted();
		const { session, services } = this.runtime;
		const model = defaultAvailableModel(services.modelRuntime.getAvailableSnapshot().filter(model => model.provider === provider));
		if (!model) this.dialogs.notify(`已登录 ${provider}，该服务没有可用的聊天模型。`, "warning");
		else if (!session.model) await session.setModel(model);
	}

	withSession(client: SessionClient, callback: WithSession): Promise<void> {
		return this.track(this.context.origin.run(client, async () => callback({ sessionManager: this.runtime.session.sessionManager, ui: this.dialogs.context(), switchSession: client.switchSession })));
	}

	async generateTitle(client: SessionClient): Promise<void> {
		if (this.disposed || this.changing) throw new Error("正在处理会话操作，请稍后再试。");
		const generate = this.context.autoTitle;
		if (!generate) throw new Error("Auto-title configuration is unavailable.");
		await this.track(this.context.origin.run(client, generate));
	}

	dispatch<A extends SessionAction>(action: A, client: SessionClient): Promise<ExecutionResult<A>>;
	dispatch(action: SessionAction, client: SessionClient): Promise<ExecutionResult> {
		if (this.disposed) return Promise.reject(new Error("会话实例已释放。"));
		return this.track(this.context.origin.run(client, () => this.perform(action)));
	}
	query<Q extends SessionQuery>(query: Q): Promise<GuiQueryResults[Q["query"]]>;
	query(query: SessionQuery): Promise<GuiQueryResults[SessionQuery["query"]]> {
		if (this.disposed) return Promise.reject(new Error("会话实例已释放。"));
		return this.track(this.readQuery(query));
	}
	private async readQuery(query: SessionQuery): Promise<GuiQueryResults[SessionQuery["query"]]> {
		if (query.query === "subagentTranscript") return this.context.subagents.read(query.runId, query.offset);
		if (query.query === "image") return this.context.payloads.image(query.id);
		if (query.query === "toolOutput") return this.context.payloads.toolOutput(query.id);
		if (this.changing) throw new Error("正在处理会话操作，请稍后再试。");
		const runtime = this.runtime;
		switch (query.query) {
			case "modelServiceCatalog": return this.context.modelServices.read(runtime.services.modelRuntime, query.provider, this.context.commandController.signal);
			case "complete": return completeCommand(this.commands, query.text);
			case "settingsFile": await runtime.services.settingsManager.flush(); return readSettingsFile();
		}
	}

	private async perform(action: SessionAction): Promise<ExecutionResult> {
		switch (action.action) {
			case "clearNotices": this.dialogs.clearNotices(action.ids); return;
			case "cancelLogin": this.loginController?.abort(); this.runtime.session.mcp.current?.cancelLogin(); return;
			case "abort":
				if (this.runtime.session.recovery.isCompacting) {
					this.runtime.session.recovery.abortCompaction();
					this.runtime.session.recovery.abortBranchSummary();
					return;
				}
				const { steering, followUp } = this.runtime.session.input.clearQueue();
				const text = [...steering, ...followUp].join("\n\n");
				if (text) this.emit({ type: "editor", sessionId: this.context.id, text, mode: "prepend" });
				this.context.cancel();
				this.runtime.session.mcp.current?.cancelLogin();
				this.loginController?.abort();
				this.runtime.session.bash.abortBash();
				await this.runtime.session.abort();
				this.publish(); return;
		}
		if (this.changing) throw new Error("正在处理会话操作，请稍后再试。");
		const { session, services } = this.runtime;
		switch (action.action) {
			case "refreshModelCatalog": return this.refreshModelCatalog();
			case "view": await openView(this, action, this.context.commandController.signal); return;
			case "consumeCodexCredit": return consumeUsageCredit(this, action, this.context.commandController.signal);
			case "prompt": return this.prompt(action);
			case "clearQueue": session.input.clearQueue(); this.publish(); return;
			case "export": await exportSession(session, action.format, (event) => this.emit(event)); return;
			case "login":
				if (this.loginController) throw new Error("已有登录流程正在进行。");
				this.loginController = new AbortController();
				this.publish();
				this.emit({ type: "auth", value: { type: "progress", message: "正在准备登录…" } });
				try {
					await runLogin(services.modelRuntime, action.provider, action.type, this.dialogs, (event) => this.emit(event), this.loginController, () => services.settingsManager.getOrCreateDeviceId());
					await this.afterLogin(action.provider, this.loginController.signal);
				} catch (error) {
					if (!this.loginController.signal.aborted || error !== this.loginController.signal.reason) throw error;
				}
				finally { this.loginController = undefined; this.emit({ type: "auth", value: null }); this.publish(); }
				return;
			case "logout": try { await services.modelRuntime.logout(action.provider); } finally { this.updateModelScope(); this.publish(); } return;
			case "compact":
				if (session.recovery.isCompacting) throw new Error("压缩已在进行。");
				try { await session.recovery.compact(action.instructions || undefined); } finally { this.publish(); } return;
		}
		if ((action.action === "reload" || action.action === "saveSettingsFile") && this.mcpLogin) {
			session.mcp.current?.cancelLogin();
			await this.mcpLogin;
		}
		await this.change(() => this.mutate(action), liveMutations.has(action.action));
	}

	async change<T>(operation: () => Promise<T>, allowRunning = false): Promise<T> {
		if (this.changing || !allowRunning && !this.idle) throw new Error("请先停止或等待当前操作结束。");
		this.changing = true;
		this.context.reports.invalidate();
		this.publish();
		try { return await operation(); } finally { this.changing = false; this.publish(); }
	}

	private async prompt(action: Extract<GuiAction, { action: "prompt" }>): Promise<GuiAction | void> {
		const runtime = this.runtime;
		const session = runtime.session;
		const signal = this.context.commandController.signal;
		if ((action.files.length || action.images.length) && rejectsAttachments(this.commands, action.text))
			throw new Error("命令不支持附件，请移除附件后再执行。");
		if (!await this.tree.isWorkspaceDirectory(this.context.commandController.signal))
			throw new Error("工作目录不存在或不是文件夹，无法发送消息。");
		const text = normalizeHistoryText(action.text);
		if (text) {
			this.historyTexts = [...this.historyTexts.filter((entry) => entry !== text), text].slice(-100);
			void this.history.append({ cwd: runtime.cwd, session: session.sessionId, text }).catch((error: unknown) => this.historyError(error));
		}
		this.publish();
		const builtin = await runBuiltin(this.commands, { cwd: runtime.cwd, dialogs: this.dialogs, emit: event => this.emit(event) }, action.text);
		signal.throwIfAborted();
		if (!builtin) return;
		if (builtin !== "prompt") return decodeGuiAction(builtin);
		this.preparing++;
		let login: Promise<void> | undefined;
		this.publish();
		try {
			if (action.text.startsWith("!")) {
				this.bashCommand = action.text.replace(/^!!?/, "");
				this.publish();
				this.context.submitted();
				const command = this.bashCommand;
				const excludeFromContext = action.text.startsWith("!!");
				await session.bash.executeBash(command, (chunk) => {
					this.bashOutput = (this.bashOutput + chunk).slice(-64_000);
					this.schedule();
				}, { excludeFromContext });
			} else {
				const files = action.files.filter((file) => file.text.length > 0).map((file) =>
					`<file name="${file.name}">\n${file.text.replace(/^\uFEFF/, "")}\n</file>\n`);
				const imageHints = action.images.flatMap((image) =>
					image.imageCount === undefined ? [] : heicHints(image.imageCount)).map((hint) => `${hint}\n`);
				const running = session.prompt([...files, ...imageHints, action.text].join(""), {
					images: action.images.map(({ data, mimeType }) => ({ type: "image" as const, data, mimeType })),
					streamingBehavior: action.behavior,
				});
				if (/^\/mcp\s+login(?:\s|$)/.test(action.text)) this.mcpLogin = login = running;
				await running;
			}
		} finally {
			if (login && this.mcpLogin === login) {
				this.mcpLogin = undefined;
				this.emit({ type: "auth", value: null });
			}
			this.bashCommand = null;
			this.bashOutput = "";
			this.preparing--;
			this.context.refreshSessions();
			this.publish();
		}
	}

	private async reload(): Promise<void> {
		const { session } = this.runtime;
		// 重载内置服务期间，界面沿用最后一次完整的工具列表。
		this.reloadingTools = session.selection.snapshot();
		try {
			const { scope, defaultScope } = await this.runtime.reload(this.context.commandController.signal);
			this.modelScope.initialize(scope, defaultScope);
		} finally {
			this.reloadingTools = undefined;
		}
	}

	private async mutate(action: SessionMutation): Promise<void> {
		const runtime = this.runtime;
		const session = runtime.session;
		switch (action.action) {
			case "navigate": {
				const result = await session.recovery.navigateTree(action.entryId, action);
				if (result.editorText) this.dialogs.context().setEditorText(result.editorText);
				return;
			}
			case "label": session.sessionManager.appendLabelChange(action.entryId, action.label); return;
			case "rename": session.setSessionName(action.name); this.context.refreshSessions(); return;
			case "reload": await this.reload(); return;
			case "model": {
				const model = runtime.services.modelRuntime.getModel(action.provider, action.id);
				if (!model) throw new Error("模型不存在。");
				await session.setModel(model); return;
			}
			case "thinking": session.setThinkingLevel(action.level); return;
			case "codexSpeed":
				setCodexSpeed(session.model?.provider, action.speed, session.sessionManager.getBranch(),
					(type, data) => session.sessionManager.appendCustomEntry(type, data));
				return;
			case "scopeModels": this.modelScope.set(runtime, action.models); return;
			case "persistModels": await this.modelScope.persist(runtime); return;
			case "persistDefaultModel": await persistDefaultModel(runtime); return;
			case "settings":
				session.recovery.setAutoCompactionEnabled(action.compaction); session.recovery.setAutoRetryEnabled(action.retry);
				session.setSteeringMode(action.steering); session.setFollowUpMode(action.followUp);
				runtime.services.settingsManager.setImageAutoResize(action.autoResize); runtime.services.settingsManager.setBlockImages(action.blockImages);
				session.setCacheWarmingMode(action.cacheWarming);
				await runtime.services.settingsManager.flush();
				await saveCompactionTokens(runtime.services.settingsManager, action); return;
			case "mcpServers":
				if (!session.mcp.tools) throw new Error("MCP 已禁用。");
				session.mcp.tools.setServers(action.names, action.enabled);
				return;
			case "tool": this.runtime.session.selection.set(action.name, action.enabled); return;
			case "toolPreset": this.runtime.session.selection.setPreset(action.preset); return;
			case "persistTools":
				await this.runtime.session.selection.persist();
				if (!this.remote) await runtime.services.settingsManager.reload();
				return;
			case "saveSettingsFile":
				await runtime.services.settingsManager.flush(); await saveSettingsFile(action.original, action.content);
				await this.reload(); return;
		}
		action satisfies never;
	}
	private historyError(error: unknown): void {
		if (this.historyWarned) return;
		this.historyWarned = true;
		this.dialogs.notify(`输入历史不可用: ${error instanceof Error ? error.message : String(error)}`, "warning");
	}
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		const infoClosed = this.context.reports.dispose();
		this.context.close();
		clearTimeout(this.timer);
		this.loginController?.abort();
		this.runtime.session.bash.abortBash();
		// 先取消会话，等待在途消息和工具写入，再释放远端资源。
		try { await Promise.all([this.runtime.dispose(), Promise.allSettled([...this.tasks])]); }
		finally { await this.remote?.dispose(); }
		this.unsubscribe?.();
		await this.history.flush();
		await infoClosed;
	}
}
