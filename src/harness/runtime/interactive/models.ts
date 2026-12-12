import type { AuthEvent, AuthPrompt, AuthType, Models } from "@earendil-works/pi-ai";
import type { ResolvedScope } from "../../models/selection/scope.ts";
import { defaultAvailableModel } from "../../models/selection/session.ts";
import type { WorkspaceRuntime } from "../open-session.ts";

export interface AuthPresentation {
	prompt(prompt: AuthPrompt & { signal: AbortSignal }): Promise<string | undefined>;
	notify(event: AuthEvent | null): void;
	connected(provider: string): void;
}

export async function runLogin(
	models: Pick<Models, "login">,
	provider: string,
	type: AuthType,
	auth: AuthPresentation,
	controller: AbortController,
	getDeviceId: () => string,
): Promise<void> {
	const { signal } = controller;
	await models.login(provider, type, {
		signal,
		notify: event => auth.notify(event),
		prompt: async prompt => {
			const promptSignal = prompt.signal ? AbortSignal.any([signal, prompt.signal]) : signal;
			const value = await auth.prompt({ ...prompt, signal: promptSignal });
			if (value !== undefined) return value;
			// SDK 可单独关闭备用输入，只有用户取消才终止整个登录。
			promptSignal.throwIfAborted();
			controller.abort();
			throw signal.reason;
		},
	}, { getDeviceId });
	if (type === "oauth") auth.connected(provider);
}

function scopeIds(scope: ResolvedScope): string[] {
	const ids = scope.scopedModels.map(model => `${model.provider}/${model.id}`);
	for (const diagnostic of scope.diagnostics) {
		if (diagnostic.code === "no-match" && !ids.includes(diagnostic.pattern)) ids.push(diagnostic.pattern);
	}
	return ids;
}

function sameScope(left: string[], right: string[]) {
	return left.length === right.length && left.every((id, index) => id === right[index]);
}

export class InteractiveModels {
	private configured: string[] = [];
	private edited: string[] | undefined;
	private defaults: string[] = [];
	private catalogRefresh: Promise<void> | undefined;
	private loginController: AbortController | undefined;

	constructor(
		private runtime: WorkspaceRuntime,
		cachedScope: string[] | undefined,
		private signal: AbortSignal,
		private changed: () => void,
		private auth: AuthPresentation,
	) {
		this.updateScope(runtime);
		this.edited = cachedScope;
	}

	// 项目配置与全局配置可以不同，只有用户手动编辑才暂停展开通配符。
	get ids() { return this.edited ?? this.configured; }
	get pending() { return this.edited; }
	get loggingIn() { return this.loginController !== undefined; }
	hasDefaultChanges() { return !sameScope(this.ids, this.defaults); }

	updateScope({ scope, defaultScope }: ReturnType<WorkspaceRuntime["resolveScopes"]>) {
		this.defaults = scopeIds(defaultScope);
		this.configured = scope === defaultScope ? this.defaults : scopeIds(scope);
	}

	async select(provider: string, id: string) {
		const { session } = this.runtime;
		const model = session.modelRuntime.getModel(provider, id);
		if (!model) throw new Error("模型不存在。");
		await session.setModel(model);
	}

	setScope(ids: string[]) {
		const available = new Set(this.runtime.session.modelRuntime.getAvailableSnapshot().map(model => `${model.provider}/${model.id}`));
		for (const id of ids) if (!available.has(id) && !this.ids.includes(id)) throw new Error(`模型不可用: ${id}`);
		this.edited = sameScope(ids, this.configured) ? undefined : ids;
	}

	async persistScope() {
		const ids = this.ids;
		this.runtime.session.settingsManager.setEnabledModels(ids);
		await this.flush();
		this.defaults = this.configured = ids;
		this.edited = undefined;
	}

	async persistDefault() {
		const { model, thinkingLevel, settingsManager } = this.runtime.session;
		if (!model) throw new Error("请先选择模型。");
		settingsManager.setDefaultModelAndProvider(model.provider, model.id);
		settingsManager.setDefaultThinkingLevel(thinkingLevel);
		await this.flush();
	}

	private async flush() {
		const settings = this.runtime.session.settingsManager;
		await settings.flush();
		// 设置写入失败时，flush 会将异常放入错误队列。
		const errors = settings.drainErrors();
		if (errors.length) throw new AggregateError(errors.map(({ error }) => error), "模型保存失败。");
	}

	// 启动和打开模型列表共享刷新。登录后的凭据已变化，必须单独刷新该服务。
	refresh() {
		if (process.env.PI_OFFLINE !== undefined) return Promise.resolve();
		return this.catalogRefresh ??= this.refreshCatalog().finally(() => { this.catalogRefresh = undefined; });
	}

	private async refreshCatalog(provider?: string, loginSignal?: AbortSignal) {
		const signal = AbortSignal.any([this.signal, AbortSignal.timeout(15_000), ...(loginSignal ? [loginSignal] : [])]);
		const { session } = this.runtime;
		const { aborted, errors } = await session.modelRuntime.refresh({
			signal, ...(provider && { providers: [provider], force: true }),
		});
		if (aborted) return;
		this.updateScope(this.runtime.resolveScopes());
		this.changed();
		if (errors.size) session.bindings.notify(`模型列表刷新失败，已使用缓存: ${[...errors.keys()].join(", ")}`, "warning");
	}

	cancelLogin() { this.loginController?.abort(); }

	async login(provider: string, type: AuthType) {
		if (this.loggingIn) throw new Error("已有登录流程正在进行。");
		const controller = this.loginController = new AbortController();
		const { signal } = controller;
		const { session } = this.runtime;
		this.changed();
		this.auth.notify({ type: "progress", message: "正在准备登录…" });
		try {
			await runLogin(session.modelRuntime, provider, type, this.auth, controller, () => session.settingsManager.getOrCreateDeviceId());
			this.updateScope(this.runtime.resolveScopes());
			if (process.env.PI_OFFLINE === undefined) await this.refreshCatalog(provider, signal);
			signal.throwIfAborted();
			const model = defaultAvailableModel(session.modelRuntime.getAvailableSnapshot().filter(model => model.provider === provider));
			if (!model) session.bindings.notify(`已登录 ${provider}，该服务没有可用的聊天模型。`, "warning");
			else if (!session.model) await session.setModel(model);
		} catch (error) {
			if (!signal.aborted || error !== signal.reason) throw error;
		} finally {
			this.loginController = undefined;
			this.auth.notify(null);
			this.changed();
		}
	}

	async logout(provider: string) {
		try { await this.runtime.session.modelRuntime.logout(provider); }
		finally { this.updateScope(this.runtime.resolveScopes()); this.changed(); }
	}
}
