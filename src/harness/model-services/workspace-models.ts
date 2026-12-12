import { join } from "node:path";
import { clampThinkingLevel, createModels, lazyStream, normalizeContext, type Api, type AssistantMessage, type AuthCheck, type Model, type Models, type ModelsRefreshOptions, type ModelsStoreEntry, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider } from "@earendil-works/pi-ai/providers/all";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import { configuredProvider } from "./catalog.ts";
import { FileCredentials } from "./credentials.ts";
import { LockedEntries } from "./locked-entries.ts";
import { LLAMA_PROVIDER_ID } from "./llama/provider.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "./remote-catalog.ts";
import type { SessionModelConfig } from "./session-config.ts";
import { streamSessionModel, type SessionStream } from "./stream.ts";
import { createVirtualModel, findLatestResponse, isVirtualModel, withVirtualModels, type VirtualModelDefinition, type ModelRouteRequest } from "./virtual-models.ts";

export class WorkspaceModels {
	readonly collection;
	private credentials: FileCredentials;
	private providers = new Map<string, Provider>();
	private native = new Map<string, Provider>();
	private routes = new Map<string, Map<string, VirtualModelDefinition>>();
	private auth = new Map<string, AuthCheck | undefined>();
	private available: readonly Model<Api>[] = [];
	private credentialOperations = new Map<string, Promise<unknown>>();
	private errors = new Map<string, string>();
	private revision = 0;

	constructor(agentDir: string, private config: SessionModelConfig, temporary?: { provider: string; key: string }) {
		this.credentials = new FileCredentials(join(agentDir, "auth.json"), temporary);
		const entries = new LockedEntries<ModelsStoreEntry>(join(agentDir, "models-store.json"));
		this.collection = createModels({ credentials: this.credentials, modelsStore: {
			read: async (id, options) => structuredClone((await entries.latest(options?.signal))[id]),
			write: async (id, entry, options) => { await entries.modify(id, async () => entry, options); },
			delete: (id, options) => entries.delete(id, options),
		} });
		const generation = getBuiltinModelDataGeneratedAt();
		for (const provider of builtinProviders()) this.providers.set(provider.id, provider.id === "radius" ? provider
			: provider.id === "openrouter" ? withPersonalizedCatalog(provider, personalizeOpenRouterCatalog, undefined, generation)
			: withRemoteCatalog(provider, undefined, generation));
	}

	private configure(id: string) {
		const config = this.config.provider(id);
		let provider = this.native.get(id) ?? this.providers.get(id);
		this.errors.delete(id);
		if (config) {
			try {
				if (config.oauth === "radius" && config.baseUrl) provider = radiusProvider({ id, name: config.name ?? id, gateway: config.baseUrl.replace(/\/v1\/?$/u, "") });
				provider = configuredProvider(id, config, provider);
			} catch (error) { this.errors.set(id, String(error)); }
		}
		const virtual = this.routes.get(id);
		if (virtual) provider = withVirtualModels(id, provider, [...virtual.values()].map(createVirtualModel));
		if (provider) this.collection.setProvider(provider);
		else this.collection.deleteProvider(id);
	}

	hasNativeProvider(id: string) { return this.native.has(id); }

	setNativeProviders(providers: readonly Provider[]) {
		this.native = new Map(providers.map(provider => [provider.id, provider]));
		for (const id of new Set([...this.collection.getProviders().map(p => p.id), ...this.providers.keys(), ...this.native.keys(), ...Object.keys(this.config.providers), ...this.routes.keys()])) this.configure(id);
	}

	async refresh(options: ModelsRefreshOptions = {}) {
		const result = await this.collection.refresh({ ...options, allowNetwork: options.allowNetwork ?? process.env.PI_OFFLINE === undefined });
		if (result.aborted) return result;
		const seq = ++this.revision;
		const available = this.collection.getAvailable(undefined, options);
		const [list, checks] = await Promise.all([available, Promise.all(this.collection.getProviders().map(async p => [p.id, await this.collection.checkAuth(p.id, options)] as const))]);
		if (seq === this.revision) { this.auth = new Map(checks); this.available = list; }
		return result;
	}

	getAvailableSnapshot() { return this.available; }
	getError() { return [...this.errors.values()].join("\n") || undefined; }
	getModel(provider: string, id: string) { return this.collection.getModel(provider, id); }
	getModels(provider?: string) { return this.collection.getModels(provider); }
	getProviders() { return this.collection.getProviders(); }
	getProvider(id: string) { return this.collection.getProvider(id); }
	getAuth(provider: string, options?: Parameters<Models["getAuth"]>[1]) { return this.collection.getAuth(provider, options); }
	async getApiKeyForProvider(provider: string) {
		try { return (await this.getAuth(provider))?.auth.apiKey; } catch { return undefined; }
	}
	checkAuth(...args: Parameters<Models["checkAuth"]>) { return this.collection.checkAuth(...args); }
	hasConfiguredAuth(provider: string) { return !!this.auth.get(provider); }
	isUsingOAuth(provider: string) { return this.auth.get(provider)?.type === "oauth"; }

	private async changeCredential<T>(id: string, signal: AbortSignal | undefined, fn: () => Promise<T>, allowNetwork = false) {
		const previous = this.credentialOperations.get(id);
		const change = (async () => {
			await previous?.catch(() => {});
			signal?.throwIfAborted();
			const value = await fn();
			const result = await this.refresh({ providers: [id], allowNetwork, ...(signal && { signal }) });
			signal?.throwIfAborted();
			const error = result.errors.get(id);
			if (error) throw error;
			return value;
		})();
		this.credentialOperations.set(id, change);
		try { return await change; } finally { if (this.credentialOperations.get(id) === change) this.credentialOperations.delete(id); }
	}
	login(...args: Parameters<Models["login"]>) {
		// llama.cpp 登录时才确定路由器地址，此前没有可供选择的目录。
		const discover = args[0] === LLAMA_PROVIDER_ID && process.env.PI_OFFLINE === undefined;
		return this.changeCredential(args[0], args[2].signal, () => this.collection.login(...args), discover);
	}
	logout(...args: Parameters<Models["logout"]>) { return this.changeCredential(args[0], args[1]?.signal, () => this.collection.logout(...args)); }
	async settleCredentialWrites() { await Promise.allSettled(this.credentialOperations.values()); await this.credentials.settle(); }

	registerVirtualModel(definition: VirtualModelDefinition) {
		const { provider, id } = definition;
		if (this.getPhysicalModel(provider, id)) throw new Error(`Virtual model ${provider}/${id} conflicts with a physical model.`);
		const routes = this.routes.get(provider) ?? new Map<string, VirtualModelDefinition>();
		routes.set(id, definition);
		this.routes.set(provider, routes);
		this.configure(provider);
		if (!this.providers.has(provider) && !this.native.has(provider) && !this.config.provider(provider)) this.auth.set(provider, { type: "api_key", source: "virtual" });
		if (this.hasConfiguredAuth(provider)) this.available = [...this.available.filter(m => m.provider !== provider || m.id !== id), createVirtualModel(definition)];
	}
	getPhysicalModel(provider: string, id: string) {
		const model = this.getModel(provider, id);
		return model && !isVirtualModel(model) ? model : undefined;
	}
	async resolveModel(model: Model<Api>, messages: ModelRouteRequest["messages"], options: Pick<ModelRouteRequest, "signal" | "reason" | "thinkingLevel" | "state"> & { failed?: AssistantMessage }) {
		const virtual = this.routes.get(model.provider)?.get(model.id);
		if (!virtual) throw new Error(`Virtual model ${model.provider}/${model.id} is not registered.`);
		const { failed, ...request } = options;
		const latest = findLatestResponse(messages);
		const previous = latest && this.getPhysicalModel(latest.provider, latest.model);
		const failedModel = failed && this.getPhysicalModel(failed.provider, failed.model);
		const route = await virtual.route({ ...request, model, messages,
			...(previous && { previous: { model: previous, ...(latest?.thinkingLevel && { thinkingLevel: latest.thinkingLevel }) } }),
			...(failedModel && failed && { failed: { model: failedModel, message: failed, ...(failed.thinkingLevel && { thinkingLevel: failed.thinkingLevel }) } }),
		});
		const target = this.getPhysicalModel(route.model.provider, route.model.id);
		if (!target || !this.hasConfiguredAuth(target.provider)) throw new Error(`Unavailable route: ${route.model.provider}/${route.model.id}`);
		return { model: target, thinkingLevel: clampThinkingLevel(target, route.thinkingLevel), state: route.state };
	}

	stream: SessionStream = (model, context, options, skipWarm) => {
		if (isVirtualModel(model)) return lazyStream(model, async () => {
			const route = await this.resolveModel(model, normalizeContext(context).messages, { reason: "direct", thinkingLevel: options?.reasoning ?? "off", ...(options?.signal && { signal: options.signal }) });
			const { headers, apiKey, env, reasoning: _reasoning, ...rest } = options ?? {};
			return this.stream(route.model, context, { ...rest, ...(route.model.provider === model.provider && { ...(apiKey && { apiKey }), ...(env && { env }), ...(headers && { headers }) }), ...(route.thinkingLevel !== "off" && { reasoning: route.thinkingLevel }), ...(rest.maxTokens && route.model.maxTokens > 0 && { maxTokens: Math.min(rest.maxTokens, route.model.maxTokens) }) }, skipWarm);
		}, undefined, options?.signal);
		const config = this.config.provider(model.provider);
		return streamSessionModel(this.collection, model, context, options, skipWarm, config);
	};
}
