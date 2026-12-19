import { setTimeout as delay } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WebHttpFetch, WebHttpResponse } from "../../../../src/harness/tools/web/network/types.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";
import { apiResponse, useWebSearch, waitForAbort } from "./search-fixture.ts";

const credentials = ["BRAVE_SEARCH_API_KEY", "EXA_API_KEY", "TAVILY_API_KEY", "TINYFISH_API_KEY", "ANYSEARCH_API_KEY"];
preserveEnv(...credentials);
const fixture = useWebSearch(config => {
	for (const name of credentials) delete process.env[name];
	config.anysearch.enabled = false;
});
const { fetchImpl } = fixture;
let format: "json" | "sse";
const rows = [{ title: "Pi docs", url: "https://example.com/docs?utm_source=exa#top", highlights: ["Pi reference"] }];
let callResponse: (id: number, signal: AbortSignal) => Promise<WebHttpResponse>;

function rpcResponse(json: string, session: boolean): WebHttpResponse {
	return httpResponse(200, format === "sse" ? `event: message\ndata: ${json}\n\n` : json, {
		"content-type": format === "sse" ? "text/event-stream" : "application/json",
		...(session && { "mcp-session-id": "test-session" }),
	});
}

function rpc(id: number, result: unknown) {
	return rpcResponse(JSON.stringify({ jsonrpc: "2.0", id, result }), true);
}

function toolResult(id: number, content: unknown, isError = false): WebHttpResponse {
	return rpc(id, { content: [{ type: "text", text: typeof content === "string" ? content : JSON.stringify(content) }], isError });
}

const mcpFetch: WebHttpFetch = async (_url, init) => {
	if (init.method === "DELETE") return httpResponse(204, "");
	if (init.method === "GET") return httpResponse(405, "");
	const request = JSON.parse(init.body ?? "null");
	if (request.method === "initialize") return rpc(request.id, {
		protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "exa", version: "test" },
	});
	if (request.method === "notifications/initialized" || request.method === "notifications/cancelled") return httpResponse(202, "");
	if (request.method === "tools/call") return callResponse(request.id, init.signal);
	throw new Error(`unexpected request: ${init.body}`);
};

beforeEach(() => {
	format = "sse";
	callResponse = async id => toolResult(id, { results: rows });
	fetchImpl.mockImplementation(mcpFetch);
});

function search(signal?: AbortSignal) {
	return fixture.runtime.search({ query: "site:example.com Pi", limit: 2 }, signal === undefined ? {} : { signal });
}
function calls(method: string) {
	return fetchImpl.mock.calls.filter(([, init]) => init.method === "POST" && JSON.parse(init.body ?? "null").method === method);
}

describe("Exa MCP 免 key 搜索", () => {
	it.each(["json", "sse"] as const)("零 API key 时通过 SDK 处理 %s 响应，沿用域名过滤和结果规范化", async (responseFormat) => {
		format = responseFormat;
		callResponse = async id => toolResult(id, { results: [
			{ title: "Excluded", url: "https://outside.test/" }, ...rows,
			{ title: "Duplicate", url: "https://example.com/docs" },
			{ title: "Fallback text", url: "https://example.com/extra", text: "Pi extra" },
			{ title: "Overflow", url: "https://example.com/overflow" },
		] });
		await expect(search()).resolves.toMatchObject({ details: { status: "success", providers: ["exa_mcp"], results: [
			{ rank: 1, provider: "exa_mcp", url: "https://example.com/docs", snippet: "Pi reference" },
			{ rank: 2, provider: "exa_mcp", url: "https://example.com/extra", snippet: "Pi extra" },
		], attempts: [{ provider: "exa_mcp", role: "primary", status: "success", result_count: 2 }] } });
		const request = calls("tools/call")[0];
		expect(request?.[0].toString()).toBe("https://mcp.exa.ai/mcp?tools=web_search_advanced_exa");
		expect(JSON.parse(request?.[1].body ?? "null").params).toEqual({ name: "web_search_advanced_exa", arguments: {
			query: "Pi", numResults: 2, type: "auto", includeDomains: ["example.com"], excludeDomains: ["csdn.com", "gitcode.com"],
			enableHighlights: true,
		} });
		for (const [, init] of fetchImpl.mock.calls) {
			expect(init.redirect).toBe("manual");
			expect(init.headers).not.toHaveProperty("authorization");
			expect(init.headers).not.toHaveProperty("x-api-key");
		}
		expect(request?.[1].headers["mcp-session-id"]).toBe("test-session");
		expect(fetchImpl.mock.calls.some(([, init]) => init.method === "DELETE" && init.headers["mcp-session-id"] === "test-session")).toBe(true);
		expect(calls("tools/list")).toHaveLength(0);
		expect(fetchImpl.mock.calls.some(([, init]) => init.method === "GET")).toBe(false);
	});

	it("MCP 将日期范围转换为结构化参数", async () => {
		await expect(fixture.runtime.search({ query: "Pi after:2026-01-01 before:2026-06-01" }, {}))
			.resolves.toMatchObject({ details: { status: "success" } });
		expect(JSON.parse(calls("tools/call")[0]?.[1].body ?? "null").params.arguments).toEqual({
			query: "Pi", numResults: fixture.config.exa_mcp.max_results, type: "auto", enableHighlights: true,
			excludeDomains: ["csdn.com", "gitcode.com"],
			startPublishedDate: "2026-01-01T00:00:00.000Z", endPublishedDate: "2026-06-01T00:00:00.000Z",
		});
	});

	it("MCP 将 recent:7d 转换为滚动发布时间下界", async () => {
		const startedAt = Date.now();
		await expect(fixture.runtime.search({ query: "Pi recent:7d" }, {})).resolves.toMatchObject({ details: { status: "success" } });
		const args = JSON.parse(calls("tools/call")[0]?.[1].body ?? "null").params.arguments;
		expect(args).toMatchObject({ query: "Pi", startPublishedDate: expect.any(String) });
		const lowerBound = Date.parse(args.startPublishedDate);
		expect(lowerBound).toBeGreaterThanOrEqual(startedAt - 7 * 86_400_000);
		expect(lowerBound).toBeLessThanOrEqual(Date.now() - 7 * 86_400_000);
	});

	it("highlights 和 text 全部保留，超长标题与正文不截断", async () => {
		const title = "Pi reference ".repeat(50).trim();
		const highlights = ["First relevant passage. ".repeat(50), "Additional passage. ".repeat(50)];
		const text = "```ts\n  const pi = 3.14;\n```\n".repeat(100);
		callResponse = async id => toolResult(id, { results: [{ title, url: "https://example.com/docs", highlights, text }] });
		const result = await search();
		const snippet = [...highlights, text].join("\n\n");
		expect(result.details).toMatchObject({ status: "success", results: [{ title, snippet }] });
		expect(result.content).toContain(title);
		expect(result.content).toContain(snippet);
	});

	it("前序主引擎失败或空结果后才回退到 MCP，主结果成功则不连接 MCP", async () => {
		fixture.config.primary_providers = ["brave_api", "exa_api", "tavily", "exa_mcp"];
		for (const id of ["brave_api", "exa_api", "tavily"] as const) fixture.config[id].api_key = "test-key";
		fetchImpl.mockImplementation(async (url, init) => {
			if (url.hostname === "mcp.exa.ai") return mcpFetch(url, init);
			return url.hostname === "api.search.brave.com" ? httpResponse(503, "unavailable") : httpResponse(200, '{"results":[]}');
		});
		await expect(search()).resolves.toMatchObject({ details: { providers: ["exa_mcp"], attempts: [
			{ provider: "brave_api", status: "failed" }, { provider: "exa_api", result_count: 0 },
			{ provider: "tavily", result_count: 0 }, { provider: "exa_mcp", status: "success" },
		] } });
		fetchImpl.mockClear().mockImplementation(async () => apiResponse("brave_api", rows));
		await expect(search()).resolves.toMatchObject({ details: { providers: ["brave_api"] } });
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it("禁用 MCP 后，缺少凭据时不请求网络", async () => {
		fixture.config.exa_mcp.enabled = false;
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "NO_PROVIDER_AVAILABLE" }, attempts: [] } });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it.each([
		[429, "limited", "RATE_LIMITED"], [402, "quota exhausted", "QUOTA_EXHAUSTED"],
		[503, "unavailable", "HTTP_ERROR"], [307, "redirect", "CONFIG_ERROR"],
	] as const)("HTTP %i %s 映射为 %s，不重试或跟随重定向", async (status, body, code) => {
		callResponse = async () => httpResponse(status, body, { location: "https://outside.test/mcp" });
		await expect(search()).resolves.toMatchObject({ details: { error: { code }, http_status: status } });
		expect(calls("tools/call")).toHaveLength(1);
		expect(fetchImpl.mock.calls.every(([url]) => url.hostname === "mcp.exa.ai")).toBe(true);
	});

	it.each([
		["You've hit Exa's free MCP rate limit.", "RATE_LIMITED"],
		["web_search_advanced_exa error (402): quota exhausted", "QUOTA_EXHAUSTED"],
		["web_search_advanced_exa error: failed", "HTTP_ERROR"],
	] as const)("MCP 工具错误 %s 不当作搜索结果", async (text, code) => {
		callResponse = async id => toolResult(id, text, true);
		await expect(search()).resolves.toMatchObject({ details: { error: { code } } });
		expect(calls("tools/call")).toHaveLength(1);
	});

	it.each(["not JSON", '{"results":{}}', '{}'])("非法结果 %s 明确报解析失败", async (content) => {
		callResponse = async id => toolResult(id, content);
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "PARSE_FAILED" } } });
	});

	it.each(["json", "sse"] as const)("%s 协议响应损坏时立即失败，不等待超时", async (responseFormat) => {
		format = responseFormat;
		callResponse = async () => rpcResponse("invalid", false);
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "PARSE_FAILED" } } });
	});

	it("MCP JSON-RPC 错误和错误内容类型沿用公开错误结构", async () => {
		callResponse = async id => httpResponse(200, JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown tool" } }), { "content-type": "application/json" });
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "CONFIG_ERROR" } } });
		callResponse = async () => httpResponse(200, "plain text");
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "UNSUPPORTED_CONTENT_TYPE" } } });
	});

	it.each(["header", "stream"] as const)("%s 超过响应上限会取消正文并保留 RESPONSE_TOO_LARGE", async (source) => {
		fixture.config.exa_mcp.response_bytes = 65536;
		const cancel = vi.fn(async () => undefined);
		callResponse = async () => {
			const response = httpResponse(200, "x".repeat(65537), { "content-type": "text/event-stream", ...(source === "header" ? { "content-length": "65537" } : {}) });
			if (response.body === null) throw new Error("missing body");
			const reader = response.body.getReader();
			return { ...response, body: { getReader: () => ({ ...reader, cancel }), cancel } };
		};
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "RESPONSE_TOO_LARGE" } } });
		expect(cancel).toHaveBeenCalled();
	});

	it.each(["provider", "total"] as const)("初始化和搜索共用 %s 超时预算", async (budget) => {
		if (budget === "provider") fixture.config.exa_mcp.timeout_seconds = 1;
		else fixture.config.total_deadline_seconds = 1;
		callResponse = (_id, signal) => waitForAbort(signal);
		fetchImpl.mockImplementation(async (url, init) => {
			if (init.method === "POST" && JSON.parse(init.body ?? "null").method === "initialize") await delay(650);
			return mcpFetch(url, init);
		});
		const started = Date.now();
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "TIMEOUT" } } });
		expect(Date.now() - started).toBeLessThan(1400);
		expect(calls("tools/call")).toHaveLength(1);
	});

	it.each([
		["握手", "不发送搜索"],
		["搜索", "仍尝试终止会话"],
	] as const)("用户取消%s时中止 HTTP 请求，%s", async (phase, _outcome) => {
		const started = Promise.withResolvers<void>();
		function block(signal: AbortSignal) {
			started.resolve();
			return waitForAbort(signal);
		}
		if (phase === "握手") fetchImpl.mockImplementationOnce((_url, init) => block(init.signal));
		else callResponse = (_id, signal) => block(signal);
		const controller = new AbortController();
		const pending = search(controller.signal);
		await started.promise;
		controller.abort();
		await expect(pending).resolves.toMatchObject({ details: { error: { code: "ABORTED" } } });
		if (phase === "握手") expect(calls("tools/call")).toHaveLength(0);
		else expect(fetchImpl.mock.calls.some(([, init]) => init.method === "DELETE")).toBe(true);
	});

	it.each(["超时（最多等一秒）", "失败"] as const)("会话终止%s不覆盖成功结果", async (failure) => {
		fetchImpl.mockImplementation(async (url, init) => {
			if (init.method !== "DELETE") return mcpFetch(url, init);
			return failure === "失败" ? httpResponse(503, "unavailable") : waitForAbort(init.signal);
		});
		const started = Date.now();
		await expect(search()).resolves.toMatchObject({ details: { status: "success", providers: ["exa_mcp"] } });
		if (failure !== "失败") expect(Date.now() - started).toBeLessThan(1400);
	});
});
