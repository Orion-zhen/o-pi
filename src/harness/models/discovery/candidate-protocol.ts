import type { ModelAuth, ModelType } from "@earendil-works/pi-ai";
import { apiProviders } from "../catalog/apis.ts";
import { isRecord } from "../../platform/record.ts";
import type { ModelCandidate } from "./model-candidates.ts";
import type { CatalogProtocol } from "./service-connection.ts";

export function candidateApi(type: ModelType, api: unknown) {
	return typeof api === "string" && apiProviders[type](api) ? { api } : {};
}

export function catalogUrl(protocol: CatalogProtocol, baseUrl: string): URL {
	const url = new URL(baseUrl);
	let path = url.pathname.replace(/\/$/, "");
	if (protocol === "anthropic" && !path.endsWith("/v1")) path += "/v1";
	// Google 与 Pi 的适配器一致，baseUrl 包含 API 版本路径。
	url.pathname = `${path}/models`;
	return url;
}

export function catalogHeaders(protocol: CatalogProtocol, auth: ModelAuth): Headers {
	const headers = new Headers({ Accept: "application/json" });
	if (protocol === "anthropic") headers.set("anthropic-version", "2023-06-01");
	if (auth.apiKey !== undefined) {
		if (protocol === "anthropic" && auth.apiKey.includes("sk-ant-oat")) {
			headers.set("Authorization", `Bearer ${auth.apiKey}`);
			headers.set("anthropic-beta", "oauth-2025-04-20");
		} else if (protocol === "anthropic") headers.set("x-api-key", auth.apiKey);
		else if (protocol === "google") headers.set("x-goog-api-key", auth.apiKey);
		else headers.set("Authorization", `Bearer ${auth.apiKey}`);
	}
	// OAuth 与自定义认证由 SDK 解析，允许覆盖或删除协议默认请求头。
	for (const [key, value] of Object.entries(auth.headers ?? {})) {
		if (value === null) headers.delete(key);
		else headers.set(key, value);
	}
	return headers;
}

function modalities(value: unknown): ("text" | "image")[] {
	return Array.isArray(value) ? value.filter(item => item === "text" || item === "image") : [];
}

export function parseCandidatePage(protocol: CatalogProtocol, payload: unknown) {
	if (!isRecord(payload)) throw new Error("模型列表不是对象");
	const entries = protocol === "google" ? payload.models : payload.data;
	if (!Array.isArray(entries)) throw new Error("模型列表缺少数组");
	const candidates: ModelCandidate[] = [];
	const inferredChats: ModelCandidate[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) throw new Error("模型不是对象");
		const rawId = protocol === "google" ? entry.name : entry.id;
		if (typeof rawId !== "string") throw new Error("模型 ID 为空");
		const id = protocol === "google" ? rawId.replace(/^models\//, "") : rawId;
		if (!id.trim()) throw new Error("模型 ID 为空");
		// Gemini 的列表也包含 embedding 等模型，只提供可用于聊天的候选。
		if (protocol === "google" && Array.isArray(entry.supportedGenerationMethods)
			&& !entry.supportedGenerationMethods.includes("generateContent")) continue;
		const architecture = isRecord(entry.architecture) ? entry.architecture : undefined;
		const output = modalities(entry.output ?? architecture?.output_modalities);
		const image = output.includes("image");
		const input = modalities(entry.input);
		if (!input.length && Array.isArray(architecture?.input_modalities) && architecture.input_modalities.includes("image")) input.push("text", "image");
		const shared = { id, ...(input.length && { input }) };
		const context = protocol === "google" ? entry.inputTokenLimit : entry.context_length ?? entry.contextWindow;
		const limits = typeof context === "number" && Number.isFinite(context) && context > 0 ? { contextWindow: context } : {};
		if (entry.type === "classifier") {
			candidates.push({ ...shared, type: "classifier", ...candidateApi("classifier", entry.api), ...limits });
		} else if (entry.type === "image" || (entry.type === undefined && image)) {
			candidates.push({ ...shared, type: "image", ...candidateApi("image", entry.api), ...(image && { output }) });
			if (entry.type === undefined && output.includes("text")) {
				inferredChats.push({ ...shared, ...candidateApi("chat", entry.api), ...limits });
			}
		} else candidates.push({ ...shared, ...candidateApi("chat", entry.api), ...limits });
	}
	const next = protocol === "google" ? payload.nextPageToken : payload.has_more === true ? payload.last_id : undefined;
	if (next !== undefined && (typeof next !== "string" || !next)) throw new Error("无效分页游标");
	if (protocol !== "google" && payload.has_more === true && next === undefined) throw new Error("缺少分页游标");
	return { candidates, inferredChats, ...(typeof next === "string" ? { cursor: next } : {}) };
}
