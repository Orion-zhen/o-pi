import type { GuiRuntime } from "./runtime.ts";
import type { ResolvedScope } from "../../../harness/models/selection/scope.ts";

function scopeIds(scope: ResolvedScope): string[] {
	const ids = scope.scopedModels.map(model => `${model.provider}/${model.id}`);
	for (const diagnostic of scope.diagnostics) {
		if (diagnostic.code === "no-match" && !ids.includes(diagnostic.pattern)) ids.push(diagnostic.pattern);
	}
	return ids;
}

export class GuiModelScope {
	private configured: string[] = [];
	private edited: string[] | undefined;
	private defaults: string[] = [];

	// 项目配置与全局配置可以不同，只有用户手动编辑才暂停展开通配符。
	get ids(): string[] { return this.edited ?? this.configured; }
	get pending(): string[] | undefined { return this.edited; }

	initialize(scope: ResolvedScope, defaults: ResolvedScope, edited = this.edited): void {
		this.defaults = scopeIds(defaults);
		this.configured = scope === defaults ? this.defaults : scopeIds(scope);
		this.edited = edited;
	}

	set(runtime: GuiRuntime, ids: string[]): void {
		const available = new Set(runtime.services.modelRuntime.getAvailableSnapshot().map(model => `${model.provider}/${model.id}`));
		for (const id of ids) if (!available.has(id) && !this.ids.includes(id)) throw new Error(`模型不可用: ${id}`);
		this.edited = ids.length === this.configured.length && ids.every((id, index) => id === this.configured[index]) ? undefined : ids;
	}

	hasDefaultChanges(): boolean {
		return this.ids.length !== this.defaults.length || this.ids.some((id, index) => id !== this.defaults[index]);
	}

	async persist(runtime: GuiRuntime): Promise<void> {
		const ids = this.ids;
		runtime.services.settingsManager.setEnabledModels(ids);
		await flushModelSettings(runtime);
		this.defaults = this.configured = ids;
		this.edited = undefined;
	}
}

export async function persistDefaultModel(runtime: GuiRuntime): Promise<void> {
	const { model, thinkingLevel } = runtime.session;
	if (!model) throw new Error("请先选择模型。");
	const settings = runtime.services.settingsManager;
	settings.setDefaultModelAndProvider(model.provider, model.id);
	settings.setDefaultThinkingLevel(thinkingLevel);
	await flushModelSettings(runtime);
}

async function flushModelSettings(runtime: GuiRuntime): Promise<void> {
	const settings = runtime.services.settingsManager;
	await settings.flush();
	// 设置写入失败时，flush 会将异常放入错误队列。
	const errors = settings.drainErrors();
	if (errors.length)
		throw new AggregateError(
			errors.map(({ error }) => error),
			"模型保存失败。",
		);
}
