import type { Provider } from "@earendil-works/pi-ai";
import { isRecord } from "../../platform/record.ts";
import type { ConfigObject } from "../config/document.ts";
import type { ModelDefinition, ProviderConfig } from "../config/schema.ts";

export const serviceConnectionTimeoutMs = 8_000;

export type CatalogProtocol = "openai" | "anthropic" | "google";

export function catalogProtocol(api: string | undefined): CatalogProtocol | undefined {
	switch (api) {
		case "openai-completions": case "openai-responses": case "mistral-conversations": return "openai";
		case "anthropic-messages": return "anthropic";
		case "google-generative-ai": return "google";
	}
}

/** 仅在聊天模型的协议和地址一致时继承连接。 */
export function catalogEndpoint(provider: Provider | undefined, api?: string) {
	if (api && provider?.baseUrl) return { api, baseUrl: provider.baseUrl };
	const models = provider?.getModels() ?? [];
	const first = models[0];
	const inherited = first && models.every(model => model.api === first.api && model.baseUrl === first.baseUrl) ? first : undefined;
	return { api: api ?? inherited?.api, baseUrl: provider?.baseUrl ?? inherited?.baseUrl };
}

// 保留显式认证方式，让只继承 SDK 连接的服务在去掉模型参数后仍是有效配置。
function connectionFields({ api, baseUrl, apiKey, oauth, authHeader = false, headers }: ConfigObject) {
	return { api, baseUrl, apiKey, oauth, authHeader, headers };
}

/** 只在内存中比较。模型顺序和请求头顺序不改变连接。 */
export function connectionKey(config: (Omit<ProviderConfig, "models"> & {
	models?: Pick<ModelDefinition, "type" | "id" | "api" | "baseUrl">[];
}) | undefined) {
	if (!config) return undefined;
	const { api, baseUrl, headers = {}, models = [] } = config;
	const endpoints = new Set<string>();
	if (!api || !baseUrl) {
		for (const model of models) {
			if ((model.type ?? "chat") !== "chat") continue;
			const protocol = model.api ?? api;
			const address = model.baseUrl ?? baseUrl;
			// 未指定的连接可能由同名 SDK 模型提供。
			endpoints.add(JSON.stringify([protocol, address, protocol && address ? undefined : model.id]));
		}
	}
	const sorted = Object.keys(headers).sort().map(key => [key, headers[key]]);
	return JSON.stringify({ ...connectionFields(config), headers: sorted, endpoints: [...endpoints].sort() });
}

function defined(fields: ConfigObject): ConfigObject {
	return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function candidateFields({ contextWindow, input, output }: ConfigObject, image: boolean) {
	return image ? { input, output } : { input, contextWindow: typeof contextWindow === "number" && contextWindow > 0 ? contextWindow : undefined };
}

/** 文图候选也需要同名聊天定义。预览只传递连接和候选字段，不带入覆盖项。 */
export function catalogConfig(config: ConfigObject): ConfigObject {
	const result = defined(connectionFields(config));
	if (Array.isArray(config.models)) {
		const models: ConfigObject[] = [];
		for (const model of config.models) {
			if (!isRecord(model)) continue;
			const fields = candidateFields(model, model.type === "image");
			// 尚未填完的模型不参与检测，也不阻塞其他候选。
			if (model.type === "classifier" && !fields.contextWindow) continue;
			models.push(defined({ type: model.type, id: model.id, api: model.api, baseUrl: model.baseUrl, ...fields }));
		}
		if (models.length) result.models = models;
	}
	return result;
}
