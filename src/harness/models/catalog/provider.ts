import { isModelType, type Api, type Model, type Provider } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { configuredModels } from "./configured.ts";
import { composeApiKeyAuth, composeOAuthAuth } from "../auth/provider-auth.ts";
import type { ProviderConfig } from "../config/schema.ts";

export function configuredProvider(id: string, config: ProviderConfig, base: Provider | undefined): Provider {
	const getAllModels = () => configuredModels(id, base?.getAllModels?.() ?? base?.getModels() ?? [], config);
	getAllModels();
	const apiKey = composeApiKeyAuth(id, base, config);
	const oauth = composeOAuthAuth(id, base, config);
	const implementation = (model: Model<Api>) => {
		if (base?.getModels().some(entry => entry.api === model.api)) return base;
		const api = getApiProvider(model.api);
		if (!api) throw new Error(`No API provider registered for api: ${model.api}`);
		return api;
	};
	return {
		...base, id, name: config.name ?? base?.name ?? id,
		...(config.baseUrl && { baseUrl: config.baseUrl }),
		auth: { ...(apiKey && { apiKey }), ...(oauth && { oauth }) },
		getAllModels, getModels: () => getAllModels().filter(model => isModelType(model, "chat")),
		stream: (model, context, options) => implementation(model).stream(model, context, options),
		streamSimple: (model, context, options) => implementation(model).streamSimple(model, context, options),
	};
}
