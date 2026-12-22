import type { SessionQuery, ClientQueryResults } from "../../protocol/queries.ts";
import { ModelServices } from "./model-catalog.ts";
import { setCodexSpeed } from "../../harness/models/codex-speed/state.ts";
import { serializeSessionBranch } from "../../harness/session/history/export.ts";
import type { AppHost } from "../app-host.ts";
import type { SessionStartEvent } from "../../harness/session/events.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import type { SessionHost } from "../../harness/session/options.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import type { SessionApprovalStore } from "../../harness/tools/approval/rules/store.ts";
import type { RemoteTarget } from "../../harness/workspace/remote/connections/target.ts";
import type { RemoteWorkspace } from "../../harness/workspace/remote/workspace.ts";
import type { ClientActionResult } from "../../protocol/actions.ts";
import type { PromptInput, SessionMutation, SessionAction } from "../../protocol/session-actions.ts";
import { completeCommand, listCommands } from "./commands.ts";
import { InteractiveInput } from "./input.ts";
import { InteractiveModels, type AuthHandlers } from "./models.ts";
import { openWorkspaceSession, type WorkspaceRuntime } from "../../harness/runtime/open-session.ts";
import { readSettingsFile, applySettings, saveSettingsFile } from "./settings.ts";
import { InteractiveUsage } from "./usage.ts";
import { connectWorkspace } from "../../harness/runtime/workspace-bindings/connect.ts";
import type { TakeRemoteWorkspace } from "../workspace/open.ts";

type InteractiveHost = Extract<SessionHost, { kind: "interactive" }>;

export interface InteractionHandlers extends Omit<InteractiveHost, "kind" | "store"> {
	auth: AuthHandlers;
	changed(): void;
	editor(text: string, mode: "replace" | "prepend", images?: PromptInput["images"]): void;
}

/** 启动时即可取消交互。停止当前操作后仍可继续使用会话。 */
export class InteractionLifetime {
	private lifetime = new AbortController();
	private command = new AbortController();
	constructor(private cancelDialogs: () => void) {}

	get signal() { return this.lifetime.signal; }
	get commandSignal() { return this.command.signal; }

	cancel() {
		this.cancelDialogs();
		this.command.abort();
		this.command = new AbortController();
	}

	close(reason?: unknown) {
		this.lifetime.abort(reason);
		this.command.abort(reason);
		this.cancelDialogs();
	}
}

interface InteractiveOptions {
	event: SessionStartEvent;
	trust: Map<string, boolean>;
	approvalStore: SessionApprovalStore;
	lifetime: InteractionLifetime;
	cachedScope?: string[] | undefined;
	target: RemoteTarget | undefined;
	takeRemote?: TakeRemoteWorkspace | undefined;
}

type InteractiveQuery = Extract<SessionQuery, { query: "modelServiceProtocols" | "modelServiceCatalog" | "complete" | "settingsFile" | "lastReply" | "systemPrompt" | "usage" | "export" }>;

/** 每个交互会话独占一个工作区会话，统一处理输入、命令、查询和取消。 */
export class InteractiveSession {
	readonly models: InteractiveModels;
	readonly input: InteractiveInput;
	private usage: InteractiveUsage;
	private tasks = new Set<Promise<unknown>>();
	private changing: "session" | "resume" | undefined;
	private reloading: {
		tools: ReturnType<WorkspaceSession["selection"]["snapshot"]>;
		task: ReturnType<WorkspaceRuntime["reload"]>;
	} | undefined;

	private constructor(
		readonly runtime: WorkspaceRuntime,
		readonly remote: RemoteWorkspace | undefined,
		private handlers: InteractionHandlers,
		private lifetime: InteractionLifetime,
		readonly modelServices: ModelServices,
		cachedScope: string[] | undefined,
	) {
		this.models = new InteractiveModels(runtime, cachedScope, lifetime.signal, handlers.changed, handlers.auth);
		this.input = new InteractiveInput(runtime.session, remote, handlers);
		this.usage = new InteractiveUsage(runtime.session);
	}

	static async open(manager: SessionManager, options: InteractiveOptions, handlers: InteractionHandlers) {
		const { lifetime, event, trust, cachedScope, target } = options;
		const { signal } = lifetime;
		const { ui, auth } = handlers;
		const remote = options.takeRemote?.() ?? (target && await connectWorkspace(target, lifetime.commandSignal));
		const modelServices = new ModelServices();
		let runtime: WorkspaceRuntime | undefined;
		try {
			if (remote && remote.root !== target?.path) throw new Error("远程工作区路径已变化，请重新连接。");
			runtime = await openWorkspaceSession(manager, {
				remote, signal, event, trust, cachedScope,
				host: { ...handlers, kind: "interactive", store: options.approvalStore },
				mcp: {
					changed: handlers.changed,
					openUrl: url => auth.notify({ type: "auth_url", url }),
				},
				onModels(config, error) {
					modelServices.bind(config);
					if (error) ui.notify(error, "error");
				},
			});
			for (const message of new Set(runtime.diagnostics)) ui.notify(message, "warning");
			const active = new InteractiveSession(runtime, remote, handlers, lifetime, modelServices, cachedScope);
			await active.input.load();
			signal.throwIfAborted();
			await runtime.session.start();
			signal.throwIfAborted();
			return active;
		} catch (error) {
			lifetime.close(error);
			try { await runtime?.dispose(); } finally { await remote?.dispose(); }
			throw error;
		}
	}

	private get commandSignal() { return this.lifetime.commandSignal; }
	get running() { return this.changing === "resume" || !this.runtime.session.isIdle || this.runtime.session.bash.isBashRunning || this.input.running; }
	get idle() { return !this.running && !this.models.loggingIn; }
	get isChanging() { return this.changing !== undefined; }
	get canChange() { return !this.changing && this.idle; }
	get canRelease() { return this.canChange && this.tasks.size === 0 && !this.runtime.session.agent.hasQueuedMessages(); }
	get canSubmit() { return !this.changing && !this.runtime.session.suspension.requested && !this.remote?.disconnected(); }
	get tools() { return this.reloading?.tools ?? this.runtime.session.selection.snapshot(); }
	get commands() { return listCommands(this.runtime.session); }

	private track<T>(task: Promise<T>): Promise<T> {
		this.tasks.add(task);
		return task.finally(() => this.tasks.delete(task));
	}

	generateTitle() {
		this.assertAvailable();
		const title = this.runtime.session.title;
		if (!title) throw new Error("Auto-title configuration is unavailable.");
		return this.track(title.generateNow());
	}

	private assertAvailable(allowChanging = false) {
		if (this.lifetime.signal.aborted) throw new Error("会话实例已释放。");
		if (!allowChanging && this.changing) throw new Error("正在处理会话操作，请稍后再试。");
	}

	async query(query: InteractiveQuery, exportHtml: AppHost["exportHtml"]): Promise<ClientQueryResults[InteractiveQuery["query"]]> {
		this.assertAvailable();
		const { session } = this.runtime;
		switch (query.query) {
			case "systemPrompt": return this.track(session.readSystemPrompt());
			case "usage": return this.track(this.usage.view(query.refresh ?? false, this.commandSignal));
			case "export": {
				const { sessionManager, sessionId, state } = session;
				if (query.format === "jsonl") return { name: `${sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(sessionManager) };
				if (!exportHtml) throw new Error("当前界面仅支持导出 JSONL。");
				const content = await this.track(exportHtml(sessionManager, state));
				return { name: `${sessionId}.html`, mimeType: "text/html", content };
			}
			case "modelServiceProtocols": return session.modelRuntime.protocols();
			case "modelServiceCatalog": return this.track(this.modelServices.read(session.modelRuntime, query, this.commandSignal));
			case "complete": return this.track(completeCommand(session, query.text));
			case "lastReply": return session.getLastAssistantText() ?? "";
			case "settingsFile": return this.track(readSettingsFile());
		}
	}

	dispatch<A extends SessionAction>(action: A): Promise<ClientActionResult<A>>;
	dispatch(action: SessionAction): Promise<ClientActionResult<SessionAction>> {
		return this.track(this.perform(action));
	}

	private async perform(action: SessionAction): Promise<ClientActionResult<SessionAction>> {
		const { session } = this.runtime;
		this.assertAvailable(action.action === "cancelLogin" || action.action === "abort");
		switch (action.action) {
			case "cancelLogin": return this.cancelLogin();
			case "pause":
				this.input.clearQueue(true);
				session.pause();
				this.handlers.changed();
				return;
			case "abort": return this.stop();
			case "resume": return this.resume();
			case "prompt": return this.input.submit(action, this.commandSignal);
			case "clearQueue": this.input.clearQueue(action.restore); this.handlers.changed(); return;
			case "refreshModelCatalog": return this.models.refresh();
			case "login": return this.models.login(action.provider, action.type);
			case "logout": return this.models.logout(action.provider);
			case "consumeCodexCredit": return this.usage.consume(action, this.commandSignal);
			case "compact":
				try { await session.recovery.compact(action.instructions || undefined); } finally { this.handlers.changed(); }
				return;
		}
		const reload = action.action === "reload" || action.action === "saveSettingsFile";
		if (reload) {
			const login = this.input.finishLogin();
			if (login) await login;
		}
		const needsIdle = reload || action.action === "navigate" || action.action === "settings";
		return this.change(() => this.mutate(action), !needsIdle);
	}

	private async resume() {
		if (!this.idle) throw new Error("请等待当前操作结束。");
		const signal = this.commandSignal;
		let task: Promise<void>;
		this.changing = "resume";
		try {
			this.handlers.changed();
			await this.input.checkWorkspace(signal);
			signal.throwIfAborted();
			task = this.runtime.session.resume();
		} finally {
			this.changing = undefined;
			this.handlers.changed();
		}
		try { await task; } finally { this.handlers.changed(); }
	}

	private cancelLogin() {
		this.models.cancelLogin();
		this.runtime.session.mcp.current?.cancelLogin();
	}

	private async stop() {
		const { session } = this.runtime;
		if (session.recovery.isCompacting) return session.recovery.abortSummary();
		this.input.clearQueue(true);
		this.lifetime.cancel();
		this.cancelLogin();
		session.bash.abortBash();
		await session.abort();
		this.handlers.changed();
	}

	async change<T>(operation: () => Promise<T>, allowRunning = false): Promise<T> {
		this.lifetime.signal.throwIfAborted();
		if (this.changing || !allowRunning && !this.idle) throw new Error("请先停止或等待当前操作结束。");
		this.changing = "session";
		this.handlers.changed();
		try { return await operation(); } finally { this.changing = undefined; this.handlers.changed(); }
	}

	private async reload() {
		const signal = this.commandSignal;
		signal.throwIfAborted();
		// 重载期间仍可读取最后一次完整的工具选择。
		const tools = this.runtime.session.selection.snapshot();
		const task = this.runtime.reload(signal);
		this.reloading = { tools, task };
		try {
			const scope = await task;
			signal.throwIfAborted();
			this.models.updateScope(scope);
		} finally { this.reloading = undefined; }
	}

	private async mutate(action: SessionMutation) {
		const { session } = this.runtime;
		switch (action.action) {
			case "navigate": {
				const text = await session.recovery.navigateTree(action.entryId, action);
				if (text) this.handlers.editor(text, "replace");
				return;
			}
			case "label": session.sessionManager.appendLabelChange(action.entryId, action.label); return;
			case "rename": return session.setSessionName(action.name);
			case "reload": return this.reload();
			case "model": return this.models.select(action.provider, action.id);
			case "thinking": return session.setThinkingLevel(action.level);
			case "codexSpeed": return setCodexSpeed(session, action.speed);
			case "scopeModels": return this.models.setScope(action.models);
			case "persistModels": return this.models.persistScope();
			case "persistDefaultModel": return this.models.persistDefault();
			case "settings": return applySettings(session, action);
			case "mcpServers":
				if (!session.mcp.current) throw new Error("MCP 已禁用。");
				session.mcp.current.selection.setServers(action.names, action.enabled);
				return;
			case "tool": return session.selection.set(action.name, action.enabled);
			case "toolPreset": return session.selection.setPreset(action.preset);
			case "persistTools": return session.selection.persist();
			case "saveSettingsFile":
				await saveSettingsFile(action.original, action.content);
				return this.reload();
		}
		action satisfies never;
	}

	async dispose() {
		this.lifetime.close();
		this.cancelLogin();
		this.runtime.session.bash.abortBash();
		// 重载会重新打开 MCP 和工具，等它结算后再关闭这些资源。
		if (this.reloading) await Promise.allSettled([this.reloading.task]);
		// 等待在途命令、工具和历史写入结束后才释放远端连接。
		try { await Promise.all([this.runtime.dispose(), Promise.allSettled(this.tasks)]); }
		finally {
			await this.remote?.dispose();
			await this.input.flush();
		}
	}
}
