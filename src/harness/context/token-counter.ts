import { createHash } from "node:crypto";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { chatModelParams, DEFAULT_ENCODING, modelToEncodingMap } from "gpt-tokenizer/mapping";
import ipaddr from "ipaddr.js";

const REMOTE_TIMEOUT_MS = 350;
export const ESTIMATED_IMAGE_TOKENS = 1200;
// 仅缓存统计用的计数和摘要，避免持有会话正文。同步工具预算不走此缓存。
const TOKEN_CACHE_MAX_ENTRIES = 2048;
const tokenCache = new Map<string, TokenCount>();
const unavailableRemoteBases = new Set<string>();

type BpeMethod = "o200k_base" | "cl100k_base" | "o200k_harmony";
type BpeCounter = typeof import("gpt-tokenizer/encoding/o200k_base").countTokens;
const modelEncodings: Readonly<Record<string, string | undefined>> = modelToEncodingMap;
const literalTextOptions = { disallowedSpecial: new Set<string>() };
interface BpeState {
	counter: BpeCounter | undefined;
	load: Promise<BpeCounter> | undefined;
}

const bpeStates: Record<BpeMethod, BpeState> = {
	o200k_base: { counter: undefined, load: undefined },
	cl100k_base: { counter: undefined, load: undefined },
	o200k_harmony: { counter: undefined, load: undefined },
};

export interface TokenCounterScope {
	modelId?: string;
}

export interface StatsCounterScope extends TokenCounterScope {
	baseUrl?: string;
	signal: AbortSignal;
}

interface TokenCount {
	tokens: number;
	confidence: "exact" | "high" | "low";
	method: BpeMethod | "remote_tokenize";
}

interface BpeProfile {
	method: BpeMethod;
	confidence: "high" | "low";
}

/** 优先使用本机或私网计数服务，本地计数与同步入口共用模型规则。 */
export async function countTextTokens(text: string, scope: StatsCounterScope): Promise<TokenCount> {
	scope.signal.throwIfAborted();
	const profile = resolveBpeProfile(scope);
	if (text.length === 0) return { ...profile, tokens: 0, confidence: "exact" };

	const key = createHash("sha256").update(scope.baseUrl ?? "").update("\0").update(scope.modelId ?? "").update("\0").update(text).digest("hex");
	const cached = tokenCache.get(key);
	if (cached) {
		tokenCache.delete(key);
		tokenCache.set(key, cached);
		return cached;
	}
	let result = await countWithLocalTokenizer(text, scope);
	if (!result) {
		const count = await loadBpeCounter(profile.method);
		scope.signal.throwIfAborted();
		result = bpeResult(text, profile, count);
	}
	tokenCache.set(key, result);
	if (tokenCache.size > TOKEN_CACHE_MAX_ENTRIES) {
		const oldest = tokenCache.keys().next().value;
		if (oldest !== undefined) tokenCache.delete(oldest);
	}
	return result;
}

/** 同步计算模型可见文本，用于工具输出预算，不触发网络请求。 */
export function countTextTokensSync(text: string, scope: TokenCounterScope): TokenCount {
	const profile = resolveBpeProfile(scope);
	if (text.length === 0) return { ...profile, tokens: 0, confidence: "exact" };
	return bpeResult(text, profile, loadBpeCounterSync(profile.method));
}

export async function countContentTokens(content: string | Array<TextContent | ImageContent>, scope: StatsCounterScope): Promise<number> {
	if (typeof content === "string") return (await countTextTokens(content, scope)).tokens;
	let total = 0;
	for (const part of content) {
		total += part.type === "image" ? ESTIMATED_IMAGE_TOKENS : (await countTextTokens(part.text, scope)).tokens;
	}
	return total;
}

function bpeResult(text: string, profile: BpeProfile, count: BpeCounter): TokenCount {
	// 文件和工具输出中的特殊 token 标记是普通文本，不作为协议控制符解析。
	return { ...profile, tokens: count(text, literalTextOptions) };
}

function loadBpeCounter(method: BpeMethod): Promise<BpeCounter> {
	const state = bpeStates[method];
	if (state.counter !== undefined) return Promise.resolve(state.counter);
	if (state.load !== undefined) return state.load;

	const created = (method === "o200k_base"
		? import("gpt-tokenizer/encoding/o200k_base")
		: method === "cl100k_base"
			? import("gpt-tokenizer/encoding/cl100k_base")
			: import("gpt-tokenizer/encoding/o200k_harmony"))
		.then((module) => {
			const counter = requireBpeCounter(module);
			state.counter = counter;
			return counter;
		})
		.catch((error: unknown) => {
			state.load = undefined;
			throw error;
		});
	state.load = created;
	return created;
}

function loadBpeCounterSync(method: BpeMethod): BpeCounter {
	const state = bpeStates[method];
	if (state.counter !== undefined) return state.counter;
	// 直接使用字面量 require，让 Bun 将同步懒加载的编码器打进独立产物。
	const counter = requireBpeCounter(method === "o200k_base"
		? require("gpt-tokenizer/encoding/o200k_base")
		: method === "cl100k_base"
			? require("gpt-tokenizer/encoding/cl100k_base")
			: require("gpt-tokenizer/encoding/o200k_harmony"));
	state.counter = counter;
	return counter;
}

function requireBpeCounter(module: unknown): BpeCounter {
	if (!isBpeModule(module)) {
		throw new Error("gpt-tokenizer module does not export countTokens");
	}
	return module.countTokens;
}

function isBpeModule(value: unknown): value is { countTokens: BpeCounter } {
	return typeof value === "object" && value !== null && "countTokens" in value && typeof value.countTokens === "function";
}

function resolveBpeProfile(scope: TokenCounterScope): BpeProfile {
	const modelId = scope.modelId?.toLowerCase().split("/").at(-1) ?? "";
	const model = modelId.split(":")[modelId.startsWith("ft:") ? 1 : 0] ?? "";
	// 库的编码表只列出覆盖项，已知聊天模型未列出时使用库的默认编码。
	const method = modelEncodings[model] ?? (Object.hasOwn(chatModelParams, model) ? DEFAULT_ENCODING : undefined);
	if (method === "o200k_base" || method === "cl100k_base" || method === "o200k_harmony") {
		return { method, confidence: "high" };
	}
	return { method: "o200k_base", confidence: "low" };
}

async function countWithLocalTokenizer(text: string, scope: StatsCounterScope): Promise<TokenCount | undefined> {
	const baseUrl = localTokenizerBaseUrl(scope.baseUrl);
	if (!baseUrl || unavailableRemoteBases.has(baseUrl)) return undefined;
	for (const request of localTokenizerRequests(baseUrl, text, scope.modelId)) {
		const tokens = await postTokenize(request.url, request.body, scope.signal);
		scope.signal.throwIfAborted();
		if (tokens !== undefined) return { tokens, confidence: "high", method: "remote_tokenize" };
	}
	unavailableRemoteBases.add(baseUrl);
	return undefined;
}

function localTokenizerRequests(baseUrl: string, text: string, modelId: string | undefined): Array<{ url: string; body: Record<string, unknown> }> {
	return [
		{ url: `${baseUrl}/tokenize`, body: { model: modelId, prompt: text, add_special_tokens: false } },
		{ url: `${baseUrl}/v1/tokenize`, body: { model: modelId, input: text, prompt: text, content: text } },
	];
}

async function postTokenize(url: string, body: Record<string, unknown>, signal: AbortSignal): Promise<number | undefined> {
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: AbortSignal.any([signal, AbortSignal.timeout(REMOTE_TIMEOUT_MS)]),
		});
		if (!response.ok) return undefined;
		return parseTokenizeResponse(await response.json());
	} catch {
		return undefined;
	}
}

function parseTokenizeResponse(value: unknown): number | undefined {
	if (!isRecord(value)) return undefined;
	const tokens = value["tokens"];
	if (Array.isArray(tokens)) return tokens.length;
	for (const key of ["input_tokens", "token_count", "count", "num_tokens", "length"]) {
		const count = value[key];
		if (typeof count === "number" && Number.isFinite(count) && count >= 0) return count;
	}
	return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** 只允许本机/私网 tokenizer，避免向公网计费 provider 发送额外请求。 */
function localTokenizerBaseUrl(value: string | undefined): string | undefined {
	if (!value) return;
	const url = URL.parse(value);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return;
	const host = url.hostname.replace(/^\[|\]$/g, "");
	if (host !== "localhost" && !host.endsWith(".localhost")) {
		try {
			const range = ipaddr.parse(host).range();
			if (range !== "loopback" && range !== "private" && range !== "linkLocal" && range !== "uniqueLocal") return;
		} catch { return; }
	}
	if (url.pathname.endsWith("/v1")) url.pathname = url.pathname.slice(0, -3);
	url.pathname = url.pathname.replace(/\/+$/, "");
	url.search = "";
	url.hash = "";
	return url.toString().replace(/\/$/, "");
}
