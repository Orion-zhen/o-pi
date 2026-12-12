import { join } from "node:path";
import { createModels, type Api, type AuthCheck, type Model, type Models, type ModelsRefreshOptions, type ModelsStoreEntry, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider } from "@earendil-works/pi-ai/providers/all";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import { modelOptions, type ProviderConfig } from "./config/schema.ts";
import { configuredProvider } from "./catalog/provider.ts";
import { catalogEndpoint } from "./discovery/service-connection.ts";
import { FileCredentials } from "./auth/credentials.ts";
import { formatNoModelSelectedMessage } from "./auth/guidance.ts";
import { LockedEntries } from "./auth/locked-entries.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "./catalog/remote.ts";
import type { SessionModelConfig } from "./config/session-config.ts";
import { streamSessionModel, type SessionStream } from "./requests/stream.ts";

export class WorkspaceModels {
	readonly collection;
	private credentials: FileCredentials;
	private providers = new Map<string, Provider>();
	private auth = new Map<string, AuthCheck | undefined>();
	private available: readonly Model<Api>[] = [];
	private credentialOperations = new Map<string, Promise<unknown>>();
	private errors = new Map<string, string>();
	private revision = 0;

	constructor(agentDir: string, private config: SessionModelConfig) {
		this.credentials = new FileCredentials(join(agentDir, "auth.json"));
		const entries = new LockedEntries<ModelsStoreEntry>(join(agentDir, "models-store.json"));
		this.collection = createModels({ credentials: this.credentials, modelsStore: {
			read: async (id, options) => (await entries.latest(options?.signal))[id],
			write: async (id, entry, options) => { await entries.modify(id, async () => entry, options); },
			delete: (id, options) => entries.delete(id, options),
		} });
		const generation = getBuiltinModelDataGeneratedAt();
		for (const provider of builtinProviders()) this.providers.set(provider.id, provider.id === "radius" ? provider
			: provider.id === "openrouter" ? withPersonalizedCatalog(provider, personalizeOpenRouterCatalog, generation)
			: withRemoteCatalog(provider, generation));
	}

	private buildProvider(id: string, config: ProviderConfig) {
		const base = config.oauth === "radius" && config.baseUrl
			? radiusProvider({ id, name: config.name ?? id, gateway: config.baseUrl.replace(/\/v1\/?$/u, "") })
			: this.providers.get(id);
		return configuredProvider(id, config, base);
	}

	previewProvider(id: string, config: ProviderConfig) {
		const provider = this.buildProvider(id, config);
		const address = catalogEndpoint(provider, config.api).baseUrl;
		const sameAddress = address === catalogEndpoint(this.getProvider(id), this.config.provider(id)?.api).baseUrl;
		// 新地址只能使用配置中明确指定的密钥，不继承原服务的登录凭据或环境密钥。
		const preview = sameAddress ? createModels({ credentials: this.credentials }) : createModels();
		preview.setProvider(sameAddress || config.apiKey ? provider : { ...provider, auth: {} });
		return preview;
	}

	private configure(id: string) {
		const config = this.config.provider(id);
		let provider = this.providers.get(id);
		this.errors.delete(id);
		if (config) {
			try {
				provider = this.buildProvider(id, config);
			} catch (error) { this.errors.set(id, String(error)); }
		}
		if (provider) this.collection.setProvider(provider);
		else this.collection.deleteProvider(id);
	}

	configureProviders() {
		for (const id of new Set([...this.collection.getProviders().map(p => p.id), ...this.providers.keys(), ...Object.keys(this.config.providers)])) this.configure(id);
	}

	async refresh(options: ModelsRefreshOptions & { allowNetwork: boolean }) {
		const result = await this.collection.refresh(options);
		if (result.aborted) return result;
		const seq = ++this.revision;
		const available = this.collection.getAvailable(undefined, options);
		const [list, checks] = await Promise.all([available, Promise.all(this.collection.getProviders().map(async p => [p.id, await this.collection.checkAuth(p.id, options)] as const))]);
		if (seq === this.revision) { this.auth = new Map(checks); this.available = list; }
		return result;
	}

	defaultThinking(model: Model<Api>) {
		const provider = this.config.provider(model.provider);
		return provider && modelOptions(provider, model.id).defaultThinkingLevel;
	}
	isConfiguredFree(provider: string, id: string) {
		const config = this.config.provider(provider);
		if (!config) return false;
		const { cost } = modelOptions(config, id);
		if (cost?.input !== 0 || cost.output !== 0 || cost.cacheRead !== 0 || cost.cacheWrite !== 0) return false;
		const model = this.getModel(provider, id);
		return !!model && !model.cost.imageOutput && !model.cost.tiers?.length;
	}
	getAvailableSnapshot() { return this.available; }
	getError() { return [...this.errors.values()].join("\n") || undefined; }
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
	getModels(provider?: string) { return this.collection.getModels(provider); }
	getProviders() { return this.collection.getProviders(); }
	getProvider(id: string) { return this.collection.getProvider(id); }
	getAuth(provider: string, options?: Parameters<Models["getAuth"]>[1]) { return this.collection.getAuth(provider, options); }
	checkAuth(...args: Parameters<Models["checkAuth"]>) { return this.collection.checkAuth(...args); }
	hasConfiguredAuth(provider: string) { return !!this.auth.get(provider); }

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
		const config = this.config.provider(model.provider);
		return streamSessionModel(this.collection, model, context, options, skipWarm, config);
	};
}
