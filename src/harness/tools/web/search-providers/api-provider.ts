import { classifyNetworkError } from "../network/errors.ts";
import { readLimitedResponseBody } from "../network/response-body.ts";
import type { WebHttpResponse } from "../network/types.ts";
import { filteredLexicalQuery, resolveDateBounds } from "./query.ts";
import { classifyHttpStatus, normalizeProviderResponse, searchFailure } from "./response.ts";
import type { NormalizedSearchParams, ResolvedApiProvider, SearchDateQuery, SearchProviderContext, SearchProviderFailure, SearchProviderResult } from "./types.ts";

interface ProviderRequest {
	url: URL;
	method: "GET" | "POST";
	headers: Record<string, string>;
	body?: string;
}

type ProviderHttpResult = { status: "success"; httpStatus: number; bytes: Uint8Array } | SearchProviderFailure;

/** 配置和已解析凭据属于本次请求，提供方不保留会话状态。 */
export async function searchApiProvider(options: ResolvedApiProvider, params: NormalizedSearchParams, context: SearchProviderContext): Promise<SearchProviderResult> {
	const now = Date.now();
	const remaining = context.deadlineAt - now;
	if (remaining <= 0) return searchFailure("TIMEOUT", "websearch deadline exceeded.");
	const timeout = AbortSignal.timeout(Math.min(options.config.timeout_seconds * 1000, remaining));
	const signal = AbortSignal.any([context.signal, timeout]);
	context.onUpdate({ content: "Searching...", details: { status: "progress", phase: "requesting" } });
	let response = await send(buildProviderRequest(options, params, now));
	if (response.status === "success" && options.id === "anysearch" && options.key !== undefined
		&& (response.httpStatus === 401 || response.httpStatus === 402 || response.httpStatus === 403)) {
		// 匿名重试沿用首次请求的超时预算，取消后不会发送。
		response = await send(buildProviderRequest({ ...options, key: undefined }, params, now));
	}
	if (response.status === "failed") return response;
	const text = new TextDecoder().decode(response.bytes);
	if (response.httpStatus < 200 || response.httpStatus >= 300) {
		const error = classifyHttpStatus(response.httpStatus, text);
		return searchFailure(error.code, error.message, response.httpStatus);
	}
	context.onUpdate({ content: "Parsing results...", details: { status: "progress", phase: "parsing" } });
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return searchFailure("PARSE_FAILED", `${options.id} returned invalid JSON.`, response.httpStatus);
	}
	return normalizeProviderResponse(options.id, parsed, response.bytes.length);

	async function send({ url, method, headers, body: payload }: ProviderRequest): Promise<ProviderHttpResult> {
		let response: WebHttpResponse;
		try {
			signal.throwIfAborted();
			response = await context.fetchImpl(url, {
				method, redirect: "manual", signal, headers, ...(payload === undefined ? {} : { body: payload }),
			});
		} catch (error) {
			const networkCode = context.userSignal.aborted ? "ABORTED" : signal.aborted ? "TIMEOUT" : classifyNetworkError(error);
			const code = networkCode === "BLOCKED_ADDRESS" ? "CONNECTION_FAILED" : networkCode;
			return searchFailure(code, sanitizeError(error, options.key));
		}
		const body = await readLimitedResponseBody(response, {
			budget: { remaining: options.config.response_bytes }, signal,
			onProgress(receivedBytes) {
				context.onUpdate({ content: `Downloading ${receivedBytes} bytes...`, details: { status: "progress", phase: "downloading", received_bytes: receivedBytes } });
			},
		});
		if (body.status === "failed") {
			const code = body.code === "ABORTED" && !context.userSignal.aborted ? "TIMEOUT" : body.code;
			return searchFailure(code, body.message, response.status);
		}
		return { status: "success", httpStatus: response.status, bytes: body.bytes };
	}
}

function buildProviderRequest({ id, config, key }: ResolvedApiProvider, params: NormalizedSearchParams, now: number): ProviderRequest {
	const url = new URL(config.endpoint);
	const { textQuery, passthroughQuery, dates, includeDomains, excludeDomains, limit } = params;
	const headers: Record<string, string> = { Accept: "application/json" };
	if (id === "brave_api") {
		const query = url.searchParams;
		const freshness = dates && braveDateFreshness(dates, now);
		query.set("q", filteredLexicalQuery(freshness === undefined ? passthroughQuery : textQuery, params));
		if (freshness !== undefined) query.set("freshness", freshness);
		query.set("count", String(limit));
		query.set("maximum_number_of_urls", String(limit));
		query.set("safesearch", "moderate");
		headers["X-Subscription-Token"] = key;
		return { url, method: "GET", headers };
	}
	if (id === "tinyfish") {
		const query = url.searchParams;
		query.set("query", textQuery);
		if (dates?.kind === "recent") query.set("recency_minutes", String(dates.days * 1440));
		else if (dates) {
			if (dates.after !== undefined) query.set("after_date", dates.after);
			if (dates.before !== undefined) query.set("before_date", dates.before);
		}
		if (includeDomains.length) query.set("include_domains", includeDomains.join(","));
		if (excludeDomains.length) query.set("exclude_domains", excludeDomains.join(","));
		headers["X-API-Key"] = key;
		return { url, method: "GET", headers };
	}

	headers["Content-Type"] = "application/json";
	if (id === "exa_api") {
		headers["x-api-key"] = key;
		headers["Exa-Beta"] = "dynamic-highlights-2026-08-28";
	} else if (key !== undefined) headers.Authorization = `Bearer ${key}`;
	return { url, method: "POST", headers, body: JSON.stringify(postBody(id, params, now)) };
}

function postBody(id: "anysearch" | "exa_api" | "tavily", params: NormalizedSearchParams, now: number) {
	const { textQuery, dates, includeDomains, excludeDomains, limit } = params;
	if (id === "anysearch") {
		return { query: filteredLexicalQuery(params.passthroughQuery, params), max_results: limit, format: "json" };
	}
	const { after, before } = resolveDateBounds(dates, now);
	if (id === "exa_api") return {
		query: textQuery,
		startPublishedDate: after,
		endPublishedDate: before,
		type: "auto",
		numResults: limit,
		contents: { highlights: { dynamic: true } },
		includeDomains: includeDomains.length ? includeDomains : undefined,
		excludeDomains: excludeDomains.length ? excludeDomains : undefined,
	};
	return {
		query: textQuery,
		start_date: after?.slice(0, 10),
		end_date: before?.slice(0, 10),
		filter_by_published_date: dates === undefined ? undefined : true,
		max_results: limit,
		search_depth: "basic",
		auto_parameters: false,
		include_answer: false,
		include_raw_content: false,
		include_images: false,
		include_domains: includeDomains.length ? includeDomains : undefined,
		exclude_domains: excludeDomains.length ? excludeDomains : undefined,
	};
}

function braveDateFreshness(dates: SearchDateQuery, now: number): string | undefined {
	if (dates.kind === "recent") {
		const presets: Readonly<Record<number, string>> = { 1: "pd", 7: "pw", 31: "pm", 365: "py" };
		const start = new Date(now - dates.days * 86_400_000).toISOString().slice(0, 10);
		return presets[dates.days] ?? `${start}to${new Date(now).toISOString().slice(0, 10)}`;
	}
	return dates.after !== undefined && dates.before !== undefined ? `${dates.after}to${dates.before}` : undefined;
}

function sanitizeError(error: unknown, key: string | undefined): string {
	const message = error instanceof Error ? error.message : String(error);
	return key === undefined ? message : message.split(key).join("REDACTED");
}
