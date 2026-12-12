import { JSON_RPC_ERROR_CODES, McpClient, McpError, McpHttpError, McpTimeoutError, StreamableHttpTransport } from "@earendil-works/pi-mcp";

import type { WebToolsConfig } from "../config-types.ts";
import { classifyNetworkError } from "../network/errors.ts";
import type { WebHttpFetch } from "../network/types.ts";
import { classifyHttpStatus, normalizeProviderResponse, searchFailure } from "./response.ts";
import { createExaMcpFetch, ExaMcpHttpError } from "./exa-mcp-http.ts";
import { resolveDateBounds } from "./query.ts";
import type { NormalizedSearchParams, SearchProviderContext, SearchProviderResult } from "./types.ts";

export async function searchExaMcp(options: {
	config: WebToolsConfig["websearch"]["exa_mcp"];
	fetchImpl: WebHttpFetch;
}, params: NormalizedSearchParams, context: SearchProviderContext): Promise<SearchProviderResult> {
	const { config } = options;
	const now = Date.now();
	const remaining = context.deadlineAt - now;
	if (remaining <= 0) return searchFailure("TIMEOUT", "websearch deadline exceeded.");
	const timeoutMs = Math.min(config.timeout_seconds * 1000, remaining);
	const timeout = AbortSignal.timeout(timeoutMs);
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, timeout, context.signal]);
	let downloadedBytes = 0;
	let closing = false;
	const endpoint = new URL(config.endpoint);
	endpoint.searchParams.set("tools", "web_search_advanced_exa");
	const transport = new StreamableHttpTransport({
		url: endpoint, openGetStream: false, reconnect: { maxRetries: 0 }, maxMessageBytes: config.response_bytes,
		fetch: createExaMcpFetch({
			...options, signal, maxBytes: config.response_bytes,
			onFailure: error => controller.abort(error),
			onBytes(bytes) {
				downloadedBytes += bytes;
				if (!closing) context.onUpdate?.({ content: `Downloading ${downloadedBytes} bytes...`, details: { status: "progress", phase: "downloading", received_bytes: downloadedBytes } });
			},
		}),
	});
	const client = new McpClient({ name: "opi", version: "1.0.0", requestTimeoutMs: timeoutMs });
	client.onError(error => controller.abort(error));
	context.onUpdate?.({ content: "Searching...", details: { status: "progress", phase: "requesting" } });
	try {
		await client.connect(transport);
		const { after, before } = resolveDateBounds(params.dates, now);
		const result = await client.callTool("web_search_advanced_exa", {
			query: params.textQuery, numResults: params.limit, type: "auto",
			startPublishedDate: after, endPublishedDate: before, enableHighlights: true,
			...(params.includeDomains.length > 0 && { includeDomains: params.includeDomains }),
			...(params.excludeDomains.length > 0 && { excludeDomains: params.excludeDomains }),
		}, { signal });
		context.onUpdate?.({ content: "Parsing results...", details: { status: "progress", phase: "parsing" } });
		const text = result.content.filter(item => item.type === "text").map(item => item.text).join("\n");
		if (result.isError) {
			const status = /error \((\d{3})\)/.exec(text)?.[1];
			const error = /rate limit/i.test(text) ? { code: "RATE_LIMITED" as const, message: "exa_mcp free rate limit exceeded." }
				: status === undefined ? { code: "HTTP_ERROR" as const, message: "exa_mcp search failed." }
				: classifyHttpStatus(Number(status), text);
			return searchFailure(error.code, error.message);
		}
		const raw: unknown = JSON.parse(text);
		return normalizeProviderResponse("exa_mcp", raw, downloadedBytes);
	} catch (error) {
		if (context.userSignal?.aborted) return searchFailure("ABORTED", "websearch request was aborted.");
		if (timeout.aborted || Date.now() >= context.deadlineAt) return searchFailure("TIMEOUT", "websearch deadline exceeded.");
		return failureFromError(controller.signal.aborted ? controller.signal.reason : error);
	} finally {
		closing = true;
		await client.close();
	}
}

function failureFromError(error: unknown): SearchProviderResult {
	if (error instanceof ExaMcpHttpError) return searchFailure(error.code, error.message);
	if (error instanceof McpHttpError) {
		if (error.message.startsWith("Unsupported MCP response content type:")) return searchFailure("UNSUPPORTED_CONTENT_TYPE", "exa_mcp returned an unsupported content type.");
		const classified = classifyHttpStatus(error.status, error.message);
		return searchFailure(classified.code, classified.message, error.status);
	}
	if (error instanceof SyntaxError) return searchFailure("PARSE_FAILED", "exa_mcp returned an invalid MCP response.");
	if (error instanceof McpTimeoutError) return searchFailure("TIMEOUT", error.message);
	if (error instanceof McpError) {
		const code = error.code === JSON_RPC_ERROR_CODES.invalidParams ? "INVALID_ARGUMENT"
			: error.code === JSON_RPC_ERROR_CODES.methodNotFound || error.code === JSON_RPC_ERROR_CODES.invalidRequest ? "CONFIG_ERROR"
			: error.code === JSON_RPC_ERROR_CODES.parseError ? "PARSE_FAILED" : "HTTP_ERROR";
		return searchFailure(code, "exa_mcp protocol request failed.");
	}
	const code = classifyNetworkError(error);
	return searchFailure(code === "BLOCKED_ADDRESS" ? "CONNECTION_FAILED" : code, error instanceof Error ? error.message : String(error));
}
