import type { ModelsConfig } from "../../models/config/schema.ts";
import { setCodexSpeed } from "../../models/codex-speed/state.ts";
import { UsageService } from "../../models/usage/service.ts";
import type { SessionStartEvent } from "../../session/events.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import type { SessionHost } from "../../session/options.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import type { SessionApprovalStore } from "../../tools/approval/rules/store.ts";
import { remoteLocation } from "../../workspace/remote/connections/target.ts";
import type { RemoteWorkspace } from "../../workspace/remote/workspace.ts";
import type { SessionMutation, SessionOperation, UsageResetResult } from "./actions.ts";
import { commandSignal, completeCommand, listCommands, registeredCommand, runBuiltin, type Navigation, type SessionView } from "./commands.ts";
import { InteractiveInput } from "./input.ts";
import { InteractiveModels, type AuthPresentation } from "./models.ts";
import { openWorkspaceSession, type WorkspaceRuntime } from "../open-session.ts";
import { applySettings, readSettingsFile, saveSettingsFile } from "./settings.ts";
import { consumeUsageCredit } from "./usage.ts";
import { connectWorkspace, managerWorkspace, type TakeRemoteWorkspace } from "../workspace-bindings/location.ts";

type InteractiveHost = Extract<SessionHost, { kind: "interactive" }>;

export interface InteractivePresentation extends Omit<InteractiveHost, "kind" | "store" | "usageService"> {
	auth: AuthPresentation;
	changed(): void;
	show(view: SessionView): void;
	editor(text: string, mode: "replace" | "prepend"): void;
	export(session: WorkspaceSession, format: "jsonl" | "html"): Promise<void>;
	onModels(config: ModelsConfig | undefined): void;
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

export interface InteractiveOptions {
	event: SessionStartEvent;
	trust: Map<string, boolean>;
	approvalStore: SessionApprovalStore;
	lifetime: InteractionLifetime;
	cachedScope?: string[] | undefined;
	takeRemote?: TakeRemoteWorkspace | undefined;
}

export type OperationResult<A extends SessionOperation = SessionOperation> =
	A extends { action: "prompt" } ? Navigation | void : A extends { action: "consumeCodexCredit" } ? UsageResetResult : void;

/** 一个交互实例拥有一个工作区会话。客户端选择、订阅与缓存策略由界面管理。 */
export class InteractiveSession {
	readonly models: InteractiveModels;
	readonly input: InteractiveInput;
	private tasks = new Set<Promise<unknown>>();
	private changing = false;
	private reloading: {
		tools: ReturnType<WorkspaceSession["selection"]["snapshot"]>;
		task: ReturnType<WorkspaceRuntime["reload"]>;
	} | undefined;

	private constructor(
		readonly runtime: WorkspaceRuntime,
		readonly remote: RemoteWorkspace | undefined,
		private presentation: InteractivePresentation,
		private lifetime: InteractionLifetime,
		private usageService: UsageService,
		cachedScope: string[] | undefined,
	) {
		this.models = new InteractiveModels(runtime, cachedScope, lifetime.signal, presentation.changed, presentation.auth);
		this.input = new InteractiveInput(runtime.session, remote, presentation);
	}

	static async open(manager: SessionManager, options: InteractiveOptions, presentation: InteractivePresentation) {
		const { lifetime, event, trust, cachedScope } = options;
		const { signal } = lifetime;
		const { ui, auth } = presentation;
		const target = remoteLocation(managerWorkspace(manager));
		const remote = options.takeRemote?.() ?? (target && await connectWorkspace(target, lifetime.commandSignal));
		const usageService = new UsageService();
		let runtime: WorkspaceRuntime | undefined;
		try {
			if (remote && remote.root !== target?.path) throw new Error("远程工作区路径已变化，请重新连接。");
			runtime = await openWorkspaceSession(manager, {
				remote, signal, event, trust, cachedScope,
				selectTrust: (title, choices) => ui.select(title, choices, { signal }),
				host: { ...presentation, kind: "interactive", store: options.approvalStore, usageService },
				mcp: {
					changed: presentation.changed,
					openUrl: url => auth.notify({ type: "auth_url", url }),
					openConfig: () => presentation.show({ kind: "mcp" }),
				},
				onModels(config, error) {
					presentation.onModels(config);
					if (error) ui.notify(error, "error");
				},
			});
			const seen = new Set<string>();
			for (const { type, message } of runtime.diagnostics) {
				const key = `${type}\0${message}`;
				if (!seen.has(key)) ui.notify(message, type);
				seen.add(key);
			}
			const active = new InteractiveSession(runtime, remote, presentation, lifetime, usageService, cachedScope);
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

	get commandSignal() { return this.lifetime.commandSignal; }
	get running() { return !this.runtime.session.isIdle || this.runtime.session.bash.isBashRunning || this.input.running; }
	get idle() { return !this.running && !this.models.loggingIn; }
	get isChanging() { return this.changing; }
	get canChange() { return !this.changing && this.idle; }
	get canRelease() { return this.canChange && this.tasks.size === 0 && !this.runtime.session.agent.hasQueuedMessages(); }
	get canSubmit() { return !this.changing && !this.remote?.disconnected(); }
	get tools() { return this.reloading?.tools ?? this.runtime.session.selection.snapshot(); }
	get commands() { return listCommands(this.runtime.session); }
	complete(text: string) { return completeCommand(this.runtime.session, text); }

	async settingsFile() {
		return readSettingsFile();
	}

	track<T>(task: Promise<T>): Promise<T> {
		this.tasks.add(task);
		return task.finally(() => this.tasks.delete(task));
	}

	generateTitle() {
		this.assertAvailable();
		const title = this.runtime.session.title;
		if (!title) throw new Error("Auto-title configuration is unavailable.");
		return this.track(title.generateNow());
	}

	assertAvailable(allowChanging = false) {
		if (this.lifetime.signal.aborted) throw new Error("会话实例已释放。");
		if (!allowChanging && this.changing) throw new Error("正在处理会话操作，请稍后再试。");
	}

	dispatch<A extends SessionOperation>(action: A): Promise<OperationResult<A>>;
	dispatch(action: SessionOperation): Promise<OperationResult> {
		return this.track(this.perform(action));
	}

	private async perform(action: SessionOperation): Promise<OperationResult> {
		const { session } = this.runtime;
		this.assertAvailable(action.action === "cancelLogin" || action.action === "abort");
		switch (action.action) {
			case "cancelLogin": return this.cancelLogin();
			case "abort": return this.stop();
			case "prompt": {
				const signal = this.commandSignal;
				const builtin = await this.input.submit(action, signal);
				if (!builtin) return;
				signal.throwIfAborted();
				const next = await runBuiltin(session, this.presentation, builtin, signal);
				signal.throwIfAborted();
				if (!next) return;
				switch (next.action) {
					case "new": case "fork": case "openSession": case "import": return next;
					default: return this.perform(next);
				}
			}
			case "clearQueue": this.clearQueue(action.restore); this.presentation.changed(); return;
			case "refreshModelCatalog": return this.models.refresh();
			case "login": return this.models.login(action.provider, action.type);
			case "logout": return this.models.logout(action.provider);
			case "view": {
				if (action.view === "system") return this.presentation.show({ kind: "system", text: await this.runtime.systemPrompt() });
				const command = registeredCommand(session, action.view);
				if (!command) throw new Error(`视图不可用: ${action.view}`);
				return command.run(action.refresh ? "refresh" : "", commandSignal(session, this.commandSignal));
			}
			case "consumeCodexCredit":
				return consumeUsageCredit(session, { usage: this.presentation.usage, usageService: this.usageService }, action, this.commandSignal);
			case "export": return this.presentation.export(session, action.format);
			case "compact":
				if (session.recovery.isCompacting) throw new Error("压缩已在进行。");
				try { await session.recovery.compact(action.instructions || undefined); } finally { this.presentation.changed(); }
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

	private cancelLogin() {
		this.models.cancelLogin();
		this.runtime.session.mcp.current?.cancelLogin();
	}

	private clearQueue(restore = false) {
		const { steering, followUp } = this.runtime.session.input.clearQueue();
		if (!restore) return;
		const text = [...steering, ...followUp].map(item => item.text).join("\n\n");
		if (text) this.presentation.editor(text, "prepend");
	}

	private async stop() {
		const { session } = this.runtime;
		if (session.recovery.isCompacting) return session.recovery.abortSummary();
		this.clearQueue(true);
		this.lifetime.cancel();
		this.cancelLogin();
		session.bash.abortBash();
		await session.abort();
		this.presentation.changed();
	}

	async change<T>(operation: () => Promise<T>, allowRunning = false): Promise<T> {
		this.lifetime.signal.throwIfAborted();
		if (this.changing || !allowRunning && !this.idle) throw new Error("请先停止或等待当前操作结束。");
		this.changing = true;
		this.presentation.changed();
		try { return await operation(); } finally { this.changing = false; this.presentation.changed(); }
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
				if (text) this.presentation.editor(text, "replace");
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
				if (!session.mcp.tools) throw new Error("MCP 已禁用。");
				session.mcp.tools.setServers(action.names, action.enabled);
				return;
			case "tool": return session.selection.set(action.name, action.enabled);
			case "toolPreset": return session.selection.setPreset(action.preset);
			case "persistTools":
				await session.selection.persist();
				if (!this.remote) await session.settingsManager.reload();
				return;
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
