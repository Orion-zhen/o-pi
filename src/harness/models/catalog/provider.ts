import { isModelType, type Api, type Model, type Provider, type StreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { resolveConfigValueOrThrow } from "../../workspace/config/resolve-value.ts";
import { configuredModels } from "./configured.ts";
import { composeApiKeyAuth, composeOAuthAuth } from "../auth/provider-auth.ts";
import type { ProviderConfig } from "../config/schema.ts";

export function configuredProvider(id: string, config: ProviderConfig, base: Provider | undefined): Provider {
	const headersByModel = new Map<string, Record<string, string>>();
	for (const [id, override] of Object.entries(config.modelOverrides ?? {})) {
		if (override.headers) headersByModel.set(id, override.headers);
	}
	for (const model of config.models ?? []) {
		if (model.headers) headersByModel.set(model.id, { ...headersByModel.get(model.id), ...model.headers });
	}

	// SDK 在发布新目录时替换模型数组。配置覆盖同样只在目录变化时合并。
	const source = () => base?.getAllModels?.() ?? base?.getModels();
	function catalog(models = source()) {
		const all = configuredModels(id, models ?? [], config, headersByModel);
		return { models, all, chat: all.filter(model => isModelType(model, "chat")) };
	}
	let current = catalog();
	function read() {
		const models = source();
		if (models !== current.models) current = catalog(models);
		return current;
	}
	const apiKey = composeApiKeyAuth(id, base, config);
	const oauth = composeOAuthAuth(id, base, config);
	const implementation = (model: Model<Api>) => {
		if (base?.getModels().some(entry => entry.api === model.api)) return base;
		const api = getApiProvider(model.api);
		if (!api) throw new Error(`No API provider registered for api: ${model.api}`);
		return api;
	};
	function stream(method: "stream" | "streamSimple", model: Model<Api>, context: TranscriptContext, options?: StreamOptions) {
		const api = implementation(model);
		const configured = headersByModel.get(model.id);
		if (!configured) return api[method](model, context, options);

		// SDK 已将模型头合入请求。只展开合并后保留的模板，避免协议层再次加入已删除的字段。
		const headers = { ...options?.headers };
		const modelHeaders = { ...model.headers };
		for (const [name, raw] of Object.entries(configured)) {
			delete modelHeaders[name];
			if (headers[name] === raw) headers[name] = resolveConfigValueOrThrow(raw, `model "${id}/${model.id}" header "${name}"`, options?.env);
		}
		return api[method]({ ...model, headers: modelHeaders }, context, { ...options, headers });
	}
	return {
		...base, id, name: config.name ?? base?.name ?? id,
		...(config.baseUrl && { baseUrl: config.baseUrl }),
		auth: { ...(apiKey && { apiKey }), ...(oauth && { oauth }) },
		getAllModels: () => read().all, getModels: () => read().chat,
		stream: (model, context, options) => stream("stream", model, context, options),
		streamSimple: (model, context, options) => stream("streamSimple", model, context, options),
	};
}
