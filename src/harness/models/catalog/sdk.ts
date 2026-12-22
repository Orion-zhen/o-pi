import { join } from "node:path";
import { createModels, type CredentialStore, type ModelsRefreshOptions, type ModelsStoreEntry, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider } from "@earendil-works/pi-ai/providers/all";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import { LockedEntries } from "../auth/locked-entries.ts";
import type { ModelsConfig, ProviderConfig } from "../config/schema.ts";
import { declaredConnection, resolveDefinitions } from "./configured.ts";
import { ModelConfigError } from "./apis.ts";
import { configuredProvider } from "./provider.ts";
import { withPersonalizedCatalog, withRemoteCatalog } from "./remote.ts";

function gateway(id: string, config: ProviderConfig & { baseUrl: string }) {
	return radiusProvider({ id, name: config.name ?? id, gateway: config.baseUrl.replace(/\/v1\/?$/u, "") });
}

function inherits(config: ProviderConfig) {
	return config.models?.some(model => {
		const { api, baseUrl } = declaredConnection(config, model);
		return !api || !baseUrl;
	});
}

/** 每次加载单独恢复原始目录。SDK Provider 内的动态模型不能跨重载复用。 */
export class SdkCatalog {
	readonly collection;
	readonly configured = new Map<string, ReturnType<typeof configuredProvider>>();
	private builtins = new Map<string, Provider>();

	constructor(agentDir: string, credentials?: CredentialStore) {
		const entries = new LockedEntries<ModelsStoreEntry>(join(agentDir, "models-store.json"));
		this.collection = createModels({ ...(credentials && { credentials }), modelsStore: {
			read: async (id, options) => (await entries.latest(options?.signal))[id],
			write: async (id, entry, options) => { await entries.modify(id, async () => entry, options); },
			delete: (id, options) => entries.delete(id, options),
		} });
	}

	previewBase(id: string, config: ProviderConfig) {
		if (config.oauth !== "radius") return this.builtins.get(id);
		const active = this.configured.get(id);
		return active?.config.oauth === "radius" && active.config.baseUrl === config.baseUrl ? active.base : gateway(id, config);
	}

	private async restore(providers: ModelsConfig["providers"], options: Pick<ModelsRefreshOptions, "signal" | "providers">) {
		const generation = getBuiltinModelDataGeneratedAt();
		for (const provider of builtinProviders()) {
			const base = provider.id === "radius" ? provider
				: provider.id === "openrouter" ? withPersonalizedCatalog(provider, personalizeOpenRouterCatalog, generation)
				: withRemoteCatalog(provider, generation);
			this.builtins.set(base.id, base);
			this.collection.setProvider(base);
		}
		const failures = new Map<string, Error>();
		for (const [id, config] of Object.entries(providers)) {
			if (config.oauth !== "radius") continue;
			try { this.collection.setProvider(gateway(id, config)); }
			catch (cause) { failures.set(id, new ModelConfigError(`Provider ${id}: invalid Radius gateway`, { cause })); }
		}
		const result = await this.collection.refresh({ allowNetwork: false, ...options });
		options.signal?.throwIfAborted();
		for (const [id, error] of result.errors) {
			const config = providers[id];
			if (config && inherits(config)) failures.set(id, new ModelConfigError(`Provider ${id}: ${error.message}`, { cause: error }));
		}
		return { failures, errors: result.errors };
	}

	async validate(providers: ModelsConfig["providers"]) {
		const needed = Object.entries(providers).filter(([, config]) => inherits(config)).map(([id]) => id);
		const { failures } = await this.restore(providers, { providers: needed });
		for (const [id, config] of Object.entries(providers)) {
			const error = failures.get(id);
			if (error) throw error;
			resolveDefinitions(id, config, this.collection.getProvider(id));
		}
	}

	async load(providers: ModelsConfig["providers"], diagnostics: string[], signal: AbortSignal) {
		const { failures, errors } = await this.restore(providers, { signal });
		for (const [id, config] of Object.entries(providers)) {
			try {
				const error = failures.get(id);
				if (error) throw error;
				const entry = configuredProvider(id, config, this.collection.getProvider(id));
				this.collection.setProvider(entry.provider);
				this.configured.set(id, entry);
			} catch (error) {
				if (!(error instanceof ModelConfigError)) throw error;
				this.remove(id);
				diagnostics.push(error.message);
			}
		}
		return { errors };
	}

	remove(id: string) {
		const builtin = this.builtins.get(id);
		if (builtin) this.collection.setProvider(builtin);
		else this.collection.deleteProvider(id);
		this.configured.delete(id);
	}

	get providers() {
		return Object.fromEntries(Array.from(this.configured, ([id, entry]) => [id, entry.config]));
	}
}
