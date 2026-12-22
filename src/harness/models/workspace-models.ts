import { join } from "node:path";
import { createModels, type Api, type Model, type Models, type ModelsRefreshOptions } from "@earendil-works/pi-ai";
import { SdkCatalog } from "./catalog/sdk.ts";
import type { ModelsConfig, ProviderConfig } from "./config/schema.ts";
import { ModelConfigError } from "./catalog/apis.ts";
import { configuredProvider } from "./catalog/provider.ts";
import { providerModels, sdkProtocols } from "./catalog/configured.ts";
import { catalogEndpoint } from "./discovery/service-connection.ts";
import { FileCredentials } from "./auth/credentials.ts";
import { formatNoModelSelectedMessage } from "./auth/guidance.ts";
import { defaultModelsPath, loadModelsConfig } from "./config/loader.ts";
import { streamSessionModel, type SessionStream } from "./requests/stream.ts";

export class WorkspaceModels {
	get collection() { return this.sdk.collection; }
	private credentials: FileCredentials;
	private lifetime = new AbortController();
	private sdk: SdkCatalog;
	private authenticated = new Set<string>();
	private available: readonly Model<Api>[] = [];
	private credentialOperations = new Map<string, Promise<unknown>>();
	private errors: string[] = [];
	private revision = 0;

	constructor(private agentDir: string, private publish: (config: ModelsConfig | undefined, error?: string) => void) {
		this.credentials = new FileCredentials(join(agentDir, "auth.json"));
		this.sdk = new SdkCatalog(agentDir, this.credentials);
	}

	protocols() {
		return Object.fromEntries(this.collection.getProviders().map(provider => {
			const active = this.sdk.configured.get(provider.id);
			const base = active ? active.base : provider;
			const gateway = active?.config.oauth === "radius" ? active.config.baseUrl : undefined;
			return [provider.id, { ...sdkProtocols(providerModels(base)), ...(gateway && { gateway }) }];
		}));
	}

	previewProvider(id: string, config: ProviderConfig) {
		const base = this.sdk.previewBase(id, config);
		const { provider } = configuredProvider(id, config, base);
		const address = catalogEndpoint(provider, config.api).baseUrl;
		const sameAddress = address === catalogEndpoint(this.collection.getProvider(id), this.sdk.configured.get(id)?.config.api).baseUrl;
		// 新地址只能使用配置中明确指定的密钥，不继承原服务的登录凭据或环境密钥。
		const preview = sameAddress ? createModels({ credentials: this.credentials }) : createModels();
		preview.setProvider(sameAddress || config.apiKey ? provider : { ...provider, auth: {} });
		return preview;
	}

	/** 目录和请求使用同一份配置。无效配置保留诊断，不阻止打开历史。 */
	async reload(parentSignal: AbortSignal) {
		const signal = this.withLifetime(parentSignal);
		let config: ModelsConfig | undefined;
		let error: string | undefined;
		const errors: string[] = [];
		try { config = await loadModelsConfig(defaultModelsPath(this.agentDir), reason => errors.push(reason)); }
		catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		const next = new SdkCatalog(this.agentDir, this.credentials);
		const result = await next.load(config?.providers ?? {}, errors, signal);
		const availability = await this.readAvailability(next.collection, signal);
		signal.throwIfAborted();
		this.collection.clearProviders();
		this.sdk = next;
		this.available = availability.available;
		this.authenticated = availability.authenticated;
		this.errors = errors;
		this.publish(config && { ...config, providers: next.providers }, error);
		return result;
	}

	private withLifetime(signal?: AbortSignal) {
		return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
	}

	private async readAvailability(collection: Models, signal: AbortSignal) {
		// 服务可能没有聊天模型，登录状态不能仅从可用目录推断。
		const checks = collection.getProviders().map(async ({ id }) =>
			await collection.checkAuth(id, { signal }) ? id : undefined);
		const [available, providers] = await Promise.all([collection.getAvailable(undefined, { signal }), Promise.all(checks)]);
		return { available, authenticated: new Set(providers.filter(id => id !== undefined)) };
	}

	private updateCatalogs(errors: Map<string, Error>) {
		for (const [id, service] of this.sdk.configured) {
			try { service.updateCatalog(); }
			catch (error) {
				if (!(error instanceof ModelConfigError)) throw error;
				// 继承来源已消失，连同认证和请求覆盖一起移除，直到重新加载配置。
				this.sdk.remove(id);
				this.authenticated.delete(id);
				this.errors.push(error.message);
				errors.set(id, error);
			}
		}
	}

	async refresh(options: ModelsRefreshOptions & { allowNetwork: boolean }) {
		const signal = this.withLifetime(options.signal);
		const { collection } = this;
		const before = collection.getProviders().map(provider => [provider.id, providerModels(provider)] as const);
		const { aborted, errors: sdkErrors } = await collection.refresh({ ...options, signal });
		const errors = new Map(sdkErrors);
		if (collection !== this.collection) return { aborted: true, errors };
		const seq = ++this.revision;
		this.updateCatalogs(errors);
		if (before.some(([id, models]) => providerModels(collection.getProvider(id)) !== models)) {
			this.publish({ providers: this.sdk.providers });
		}
		if (!aborted) {
			try {
				const { available, authenticated } = await this.readAvailability(collection, signal);
				if (collection === this.collection && seq === this.revision) {
					this.available = available;
					this.authenticated = authenticated;
				}
				return { aborted, errors };
			} catch (error) {
				if (!signal.aborted || error !== signal.reason) throw error;
			}
		}
		if (collection !== this.collection || seq !== this.revision) return { aborted: true, errors };
		// 取消不会回滚 SDK 已发布的目录。保留上次通过认证的 ID，但使用最新定义。
		const approved = new Map<string, Set<string>>();
		for (const { provider, id } of this.available) {
			if (!this.authenticated.has(provider)) continue;
			const ids = approved.get(provider);
			if (ids) ids.add(id);
			else approved.set(provider, new Set([id]));
		}
		this.available = this.collection.getModels().filter(model => approved.get(model.provider)?.has(model.id));
		return { errors, aborted: true };
	}

	loginModel(provider: string) {
		const recommended = this.collection.getProvider(provider)?.getDefaultModelId?.();
		if (recommended) {
			const model = this.available.find(model => model.provider === provider && model.id === recommended);
			if (model) return model;
		}
		return this.available.find(model => model.provider === provider);
	}

	defaultThinking(model: Model<Api>) {
		return this.sdk.configured.get(model.provider)?.options(model.id)?.defaultThinkingLevel;
	}
	isConfiguredFree(provider: string, id: string) {
		return this.sdk.configured.get(provider)?.options(id)?.free === true;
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
	getAuth(provider: string, options?: Parameters<Models["getAuth"]>[1]) {
		return this.collection.getAuth(provider, { ...options, signal: this.withLifetime(options?.signal) });
	}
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
	async dispose() {
		// SDK 取消等待锁的请求，但已发出的令牌轮换必须写回后才能退出。
		this.lifetime.abort();
		await Promise.allSettled(this.credentialOperations.values());
		await this.credentials.settle();
	}

	stream: SessionStream = (model, context, options, skipWarm) => {
		const config = this.sdk.configured.get(model.provider)?.options(model.id);
		return streamSessionModel(this.collection, model, context, { ...options, signal: this.withLifetime(options?.signal) }, skipWarm, config);
	};
}
