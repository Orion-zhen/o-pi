import type { AnyModel, Provider, ProviderHeaders } from "@earendil-works/pi-ai";
import { modelApis } from "./apis.ts";
import { resolveConfigValueOrThrow } from "../../config/resolve-value.ts";
import { configuredModels, providerModels } from "./configured.ts";
import { composeApiKeyAuth, composeOAuthAuth } from "../auth/provider-auth.ts";
import type { ProviderConfig } from "../config/schema.ts";
import { modelKey } from "../model.ts";

export function configuredProvider(id: string, config: ProviderConfig, base: Provider | undefined) {
	let current = configuredModels(id, config, base);
	function updateCatalog() {
		if (providerModels(base) !== current.source) current = configuredModels(id, config, base);
	}
	function request<M extends AnyModel, O extends { headers?: ProviderHeaders; env?: Record<string, string> } | undefined>(model: M, options: O) {
		const configured = current.templates.get(modelKey(model));
		if (!configured) return { model, options };
		// SDK 已合并模型头。只展开仍生效的模板，避免协议层重新加入已删除的字段。
		const headers = { ...options?.headers };
		for (const [name, raw] of Object.entries(configured)) {
			if (headers[name] === raw) headers[name] = resolveConfigValueOrThrow(raw, `model "${id}/${model.id}" header "${name}"`, options?.env);
		}
		return { model: { ...model, headers: {} }, options: { ...options, headers } };
	}
	const apiKey = composeApiKeyAuth(id, base, config);
	const oauth = composeOAuthAuth(id, base, config);
	const provider: Provider = {
		...base, id, name: config.name ?? base?.name ?? id,
		...(config.baseUrl && { baseUrl: config.baseUrl }),
		auth: { ...(apiKey && { apiKey }), ...(oauth && { oauth }) },
		getAllModels: () => current.all, getModels: () => current.chat,
		stream(model, context, options) {
			const prepared = request(model, options);
			return modelApis.chat(base, model).stream(prepared.model, context, prepared.options);
		},
		streamSimple(model, context, options) {
			const prepared = request(model, options);
			return modelApis.chat(base, model).streamSimple(prepared.model, context, prepared.options);
		},
	};
	if (base?.classify || config.models?.some(model => model.type === "classifier")) {
		provider.classify = (model, context, options) => {
			const prepared = request(model, options);
			return modelApis.classifier(base, model)(prepared.model, context, prepared.options);
		};
	}
	if (base?.generateImages || config.models?.some(model => model.type === "image")) {
		provider.generateImages = (model, context, options) => {
			const prepared = request(model, options);
			return modelApis.image(base, model)(prepared.model, context, prepared.options);
		};
	}
	return { provider, base, config, updateCatalog, options: (model: string) => current.options.get(model) };
}
