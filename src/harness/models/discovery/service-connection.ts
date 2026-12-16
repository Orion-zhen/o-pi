import type { Provider } from "@earendil-works/pi-ai";
import { isRecord } from "../../platform/record.ts";
import type { ConfigObject } from "../config/document.ts";
import { catalogProtocol } from "./candidate-protocol.ts";

export const serviceConnectionTimeoutMs = 8_000;

/** 只有所有模型的协议和地址一致时，才能从模型继承连接。 */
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
export function connectionKey(config: ConfigObject | undefined) {
	if (!config) return undefined;
	const { api, baseUrl, headers = {}, ...auth } = connectionFields(config);
	const endpoints = new Set<string>();
	if ((!api || !baseUrl) && Array.isArray(config.models)) {
		for (const model of config.models) {
			if (!isRecord(model)) continue;
			const protocol = model.api ?? api;
			const address = model.baseUrl ?? baseUrl;
			// 未指定的连接可能由同名 SDK 模型提供。
			endpoints.add(JSON.stringify([protocol, address, protocol && address ? undefined : model.id]));
		}
	}
	const sorted = isRecord(headers) ? Object.keys(headers).sort().map(key => [key, headers[key]]) : headers;
	return JSON.stringify([api, baseUrl, auth, sorted, [...endpoints].sort()]);
}

function defined(fields: ConfigObject): ConfigObject {
	return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function candidateFields({ contextWindow, input }: ConfigObject) {
	return { input, contextWindow: typeof contextWindow === "number" && contextWindow > 0 ? contextWindow : undefined };
}

/** 远端查询只需要连接。继承模型地址或读取本地目录时才需要模型定义。 */
export function catalogConfig(config: ConfigObject): ConfigObject {
	const result = defined(connectionFields(config));
	if (result.baseUrl && typeof result.api === "string" && catalogProtocol(result.api)) return result;
	if (Array.isArray(config.models)) {
		result.models = config.models.filter(isRecord).map(model => defined({
			id: model.id, api: model.api, baseUrl: model.baseUrl, ...candidateFields(model),
		}));
	}
	if (isRecord(config.modelOverrides)) {
		const overrides: ConfigObject = {};
		for (const [id, model] of Object.entries(config.modelOverrides)) {
			if (isRecord(model)) overrides[id] = defined(candidateFields(model));
		}
		result.modelOverrides = overrides;
	}
	return result;
}
