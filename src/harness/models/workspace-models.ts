import { join } from "node:path";
import { createModels, type Api, type Model, type Models, type ModelsRefreshOptions, type ModelsStoreEntry, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider } from "@earendil-works/pi-ai/providers/all";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import { modelOptions, type ModelsConfig, type ProviderConfig } from "./config/schema.ts";
import { configuredProvider } from "./catalog/provider.ts";
import { catalogEndpoint } from "./discovery/service-connection.ts";
import { FileCredentials } from "./auth/credentials.ts";
import { formatNoModelSelectedMessage } from "./auth/guidance.ts";
import { LockedEntries } from "./auth/locked-entries.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "./catalog/remote.ts";
import { defaultModelsPath, loadModelsConfig } from "./config/loader.ts";
import { streamSessionModel, type SessionStream } from "./requests/stream.ts";

export class WorkspaceModels {
	readonly collection;
	private credentials: FileCredentials;
	private builtins = new Map<string, Provider>();
	private config: ModelsConfig["providers"] = {};
	private authenticated = new Set<string>();
	private available: readonly Model<Api>[] = [];
	private credentialOperations = new Map<string, Promise<unknown>>();
	private errors: string[] = [];
	private revision = 0;

	constructor(private agentDir: string, private publish: (config: ModelsConfig | undefined, error?: string) => void) {
		this.credentials = new FileCredentials(join(agentDir, "auth.json"));
		const entries = new LockedEntries<ModelsStoreEntry>(join(agentDir, "models-store.json"));
		this.collection = createModels({ credentials: this.credentials, modelsStore: {
			read: async (id, options) => (await entries.latest(options?.signal))[id],
			write: async (id, entry, options) => { await entries.modify(id, async () => entry, options); },
			delete: (id, options) => entries.delete(id, options),
		} });
		const generation = getBuiltinModelDataGeneratedAt();
		for (const provider of builtinProviders()) this.builtins.set(provider.id, provider.id === "radius" ? provider
			: provider.id === "openrouter" ? withPersonalizedCatalog(provider, personalizeOpenRouterCatalog, generation)
			: withRemoteCatalog(provider, generation));
	}

	private buildProvider(id: string, config: ProviderConfig) {
		const base = config.oauth === "radius"
			? radiusProvider({ id, name: config.name ?? id, gateway: config.baseUrl.replace(/\/v1\/?$/u, "") })
			: this.builtins.get(id);
		return configuredProvider(id, config, base);
	}

	previewProvider(id: string, config: ProviderConfig) {
		const provider = this.buildProvider(id, config);
		const address = catalogEndpoint(provider, config.api).baseUrl;
		const sameAddress = address === catalogEndpoint(this.collection.getProvider(id), this.config[id]?.api).baseUrl;
		// 新地址只能使用配置中明确指定的密钥，不继承原服务的登录凭据或环境密钥。
		const preview = sameAddress ? createModels({ credentials: this.credentials }) : createModels();
		preview.setProvider(sameAddress || config.apiKey ? provider : { ...provider, auth: {} });
		return preview;
	}

	/** 目录和请求使用同一份配置。无效配置保留诊断，不阻止打开历史。 */
	async reload() {
		let config: ModelsConfig | undefined;
		let error: string | undefined;
		const errors: string[] = [];
		try { config = await loadModelsConfig(defaultModelsPath(this.agentDir), reason => errors.push(reason)); }
		catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		const providers = config?.providers ?? {};
		const existing = this.collection.getProviders().map(provider => provider.id);
		for (const id of new Set([...existing, ...this.builtins.keys(), ...Object.keys(providers)])) {
			const settings = providers[id];
			let provider = this.builtins.get(id);
			if (settings) {
				try { provider = this.buildProvider(id, settings); }
				catch (cause) {
					delete providers[id];
					errors.push(String(cause));
				}
			}
			if (provider) this.collection.setProvider(provider);
			else this.collection.deleteProvider(id);
		}
		this.config = providers;
		this.errors = errors;
		this.publish(config, error);
	}

	async refresh(options: ModelsRefreshOptions & { allowNetwork: boolean }) {
		const result = await this.collection.refresh(options);
		if (result.aborted) return result;
		const seq = ++this.revision;
		// 已认证的服务可能没有聊天模型，登录状态不能仅从可用目录推断。
		const checks = this.collection.getProviders().map(async ({ id }) =>
			await this.collection.checkAuth(id, options) ? id : undefined);
		const [available, providers] = await Promise.all([this.collection.getAvailable(undefined, options), Promise.all(checks)]);
		if (seq === this.revision) {
			this.authenticated = new Set(providers.filter(id => id !== undefined));
			this.available = available;
		}
		return result;
	}

	defaultThinking(model: Model<Api>) {
		const provider = this.config[model.provider];
		return provider && modelOptions(provider, model.id).defaultThinkingLevel;
	}
	isConfiguredFree(provider: string, id: string) {
		const config = this.config[provider];
		if (!config) return false;
		const { cost } = modelOptions(config, id);
		if (cost?.input !== 0 || cost.output !== 0 || cost.cacheRead !== 0 || cost.cacheWrite !== 0) return false;
		const model = this.getModel(provider, id);
		return !!model && !model.cost.imageOutput && !model.cost.tiers?.length;
	}
	getAvailableSnapshot() { return this.available; }
	getError() { return this.errors.join("\n") || undefined; }
	resolveModel(reference: string | null, current: Model<Api> | undefined) {
		if (reference === null) {
			if (!current) throw new Error(formatNoModelSelectedMessage());
			return current;
		}
		// 提供方和模型 ID 都可能包含斜杠，优先保留首个分隔点的精确匹配。
		for (const { index } of reference.matchAll(/\//g)) {
			const model = this.getModel(reference.slice(0, index), reference.slice(index + 1));
			if (model) return model;
		}
		throw new Error(`Configured model is unavailable: ${reference}`);
	}
	getModel(provider: string, id: string) { return this.collection.getModel(provider, id); }
	getProviders() { return this.collection.getProviders(); }
	getAuth(provider: string, options?: Parameters<Models["getAuth"]>[1]) { return this.collection.getAuth(provider, options); }
	checkAuth(...args: Parameters<Models["checkAuth"]>) { return this.collection.checkAuth(...args); }
	hasConfiguredAuth(provider: string) { return this.authenticated.has(provider); }

	private async changeCredential<T>(id: string, signal: AbortSignal | undefined, fn: () => Promise<T>) {
		const previous = this.credentialOperations.get(id);
		const change = (async () => {
			await previous?.catch(() => {});
			signal?.throwIfAborted();
			const value = await fn();
			const result = await this.refresh({ providers: [id], allowNetwork: false, ...(signal && { signal }) });
			signal?.throwIfAborted();
			const error = result.errors.get(id);
			if (error) throw error;
			return value;
		})();
		this.credentialOperations.set(id, change);
		try { return await change; } finally { if (this.credentialOperations.get(id) === change) this.credentialOperations.delete(id); }
	}
	login(...args: Parameters<Models["login"]>) {
		return this.changeCredential(args[0], args[2].signal, () => this.collection.login(...args));
	}
	logout(...args: Parameters<Models["logout"]>) { return this.changeCredential(args[0], args[1]?.signal, () => this.collection.logout(...args)); }
	async settleCredentialWrites() { await Promise.allSettled(this.credentialOperations.values()); await this.credentials.settle(); }

	stream: SessionStream = (model, context, options, skipWarm) => {
		const config = this.config[model.provider];
		return streamSessionModel(this.collection, model, context, options, skipWarm, config);
	};
}
