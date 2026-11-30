import { equalConfigValues } from "../config/values.ts";
import { configObject, type ConfigObject } from "./document.ts";

export const serviceConnectionTimeoutMs = 8_000;

export interface ServiceConnectionCheck {
	status: "connected" | "catalog" | "auth-failed" | "invalid-address" | "network-error" | "timeout" | "server-error" | "rate-limited" | "unsupported" | "invalid-response" | "http-error";
	httpStatus: number | null;
	checkedAt: number;
	latencyMs: number;
}

// 磁盘文档可能正待修复。候选查询只比较连接字段，认证仍取自已加载的会话。
function connectionFields(config: ConfigObject | undefined) {
	if (!config) return undefined;
	const { api, baseUrl, apiKey, oauth, authHeader = false, headers = {} } = config;
	const endpoints = new Set<string>();
	if ((!api || !baseUrl) && Array.isArray(config.models)) {
		for (const model of config.models) {
			if (!configObject(model)) continue;
			const protocol = model.api ?? api;
			const address = model.baseUrl ?? baseUrl;
			// 未指定的连接可能由同名 SDK 模型提供。
			endpoints.add(JSON.stringify([protocol, address, protocol && address ? undefined : model.id]));
		}
	}
	return { api, baseUrl, apiKey, oauth, authHeader, headers, endpoints: [...endpoints].sort() };
}

/** 仅在内存中比较，不把凭据作为标识传出。 */
export function sameServiceConnection(left: ConfigObject | undefined, right: ConfigObject | undefined): boolean {
	return equalConfigValues(connectionFields(left), connectionFields(right));
}
