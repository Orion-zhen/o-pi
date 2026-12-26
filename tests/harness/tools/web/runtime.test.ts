import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Agent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WebToolsRuntime } from "../../../../src/harness/tools/web/core/types.ts";
import type { WebHttpFetch, WebHttpResponse } from "../../../../src/harness/tools/web/network/types.ts";
import { createWebToolsRuntime } from "../../../../src/harness/tools/web/runtime.ts";
import { type ApiProvider, apiResponse, requestGate } from "./search-fixture.ts";
import { mockWebToolsConfig } from "./config-fixture.ts";
import { textOnly } from "./fetch-fixture.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { useTestConfigs, preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

type HttpFetch = (url: URL, init: Parameters<WebHttpFetch>[1] & { dispatcher: Agent }) => Promise<WebHttpResponse>;
const http = vi.hoisted(() => vi.fn<HttpFetch>());
vi.mock("undici/index.js", async (importOriginal) => ({
	...await importOriginal<typeof import("undici")>(),
	fetch: http,
}));

const params = { query: "official pi docs", limit: 1 };
const runtimes: WebToolsRuntime[] = [];
const temp = useTempDir("o-pi-web-runtime-");
const configFile = useTestConfigs();
preserveEnv("BRAVE_SEARCH_API_KEY", "EXA_API_KEY", "TAVILY_API_KEY", "TINYFISH_API_KEY");

beforeEach(async () => {
	await writeFile(configFile("web-tools"), JSON.stringify({ websearch: { anysearch: { enabled: false }, exa_mcp: { enabled: false } } }));
	process.env.BRAVE_SEARCH_API_KEY = "test-key";
	delete process.env.EXA_API_KEY;
	delete process.env.TAVILY_API_KEY;
	delete process.env.TINYFISH_API_KEY;
	http.mockReset().mockImplementation(async () => httpResponse(200, "hello world"));
});

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

function mockConfig() {
	const config = mockWebToolsConfig();
	config.websearch.anysearch.enabled = false;
	config.websearch.exa_mcp.enabled = false;
	return config;
}

function orderedSearch() {
	const { websearch } = mockConfig();
	websearch.primary_providers = ["brave_api", "exa_api", "tavily", "exa_mcp"];
	return websearch;
}

describe("web-tools runtime", () => {
	it.each([
		["pi recent:0d", false, "INVALID_ARGUMENT"],
		["pi", true, "ABORTED"],
	] as const)("搜索提前结束不执行凭据命令：%s，已取消=%s", async (query, cancelled, code) => {
		const marker = path.join(temp.path, "unused-credential");
		mockConfig().websearch.brave_api.api_key = `!printf unexpected > "${marker}"`;
		const result = await trackRuntime().search({ query }, cancelled ? { signal: AbortSignal.abort() } : {});
		expect(result.details).toMatchObject({ status: "failed", error: { code } });
		expect(http).not.toHaveBeenCalled();
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("api_key 为空时不创建 provider，引用可用后自动恢复", async () => {
		const search = mockConfig().websearch;
		search.brave_api.api_key = "";
		http.mockImplementation(async () => searchResponse("brave_api"));
		const runtime = trackRuntime();

		await expect(runtime.search({ query: "example", limit: 1 }, {})).resolves.toMatchObject({ details: { status: "failed", error: { code: "NO_PROVIDER_AVAILABLE" }, attempts: [] } });
		expect(http).not.toHaveBeenCalled();
		search.brave_api.api_key = "$BRAVE_SEARCH_API_KEY";
		await expect(runtime.search(params, {})).resolves.toMatchObject({ details: { providers: ["brave_api"] } });
		expect(http).toHaveBeenCalledOnce();
	});

	it("固定顺序贯穿真实请求适配，失败和空结果后继续，Tavily 有结果即停止", async () => {
		const search = orderedSearch();
		for (const id of ["brave_api", "exa_api", "tavily"] as const) {
			search[id].enabled = true;
			search[id].api_key = "test-key";
		}
		http.mockImplementation(async (url) => {
			if (url.toString().startsWith(search.brave_api.endpoint)) return httpResponse(503, "unavailable");
			if (url.toString().startsWith(search.exa_api.endpoint)) return httpResponse(200, '{"results":[]}');
			if (url.toString().startsWith(search.tavily.endpoint)) return searchResponse("tavily");
			throw new Error(`unexpected provider: ${url}`);
		});
		await expect(trackRuntime().search({ query: "research papers about agents", limit: 8 }, {})).resolves.toMatchObject({
			details: { status: "success", providers: ["tavily"], attempts: [
				{ provider: "brave_api", status: "failed", http_status: 503 },
				{ provider: "exa_api", status: "success", result_count: 0 },
				{ provider: "tavily", status: "success", result_count: 1 },
			] },
		});
		expect(http).toHaveBeenCalledTimes(3);
	});

	it.each(["not JSON", "null"])("提供方返回损坏响应 %s 时保留解析错误并回退", async (body) => {
		const search = orderedSearch();
		search.exa_api.api_key = "exa-key";
		http.mockImplementation(async (url) => url.hostname === "api.search.brave.com"
			? httpResponse(200, body)
			: searchResponse("exa_api"));
		await expect(trackRuntime().search({ query: "pi docs" }, {}))
			.resolves.toMatchObject({ details: { status: "success", providers: ["exa_api"], attempts: [
				{ provider: "brave_api", status: "failed", error: { code: "PARSE_FAILED" } },
				{ provider: "exa_api", status: "success" },
			] } });
		expect(http).toHaveBeenCalledTimes(2);
	});

	it("按配置顺序跳过禁用和缺少凭据的引擎", async () => {
		const search = mockConfig().websearch;
		search.primary_providers = ["tavily", "exa_api", "brave_api", "exa_mcp"];
		search.tavily.enabled = false;
		const marker = path.join(temp.path, "disabled-credential");
		search.tavily.api_key = `!printf unexpected > "${marker}"`;
		search.exa_api.api_key = "";
		http.mockResolvedValue(searchResponse("brave_api"));
		await expect(trackRuntime().search({ query: "example", limit: 1 }, {})).resolves.toMatchObject({
			details: { status: "success", providers: ["brave_api"], attempts: [{ provider: "brave_api" }] },
		});
		expect(http).toHaveBeenCalledOnce();
		expect(http.mock.calls[0]?.[0].hostname).toBe("api.search.brave.com");
		await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("调整顺序不会合并到旧顺序的进行中请求，全部禁用后不发送请求", async () => {
		const search = orderedSearch();
		search.exa_api.api_key = "exa-key";
		const gate = requestGate();
		http.mockImplementation(async (url) => {
			if (url.toString().startsWith(search.brave_api.endpoint)) {
				await gate.wait();
				return searchResponse("brave_api");
			}
			return searchResponse("exa_api");
		});
		const runtime = trackRuntime();
		const params = { query: "same query", limit: 1 };
		const first = runtime.search(params, {});
		await gate.started;
		try {
			search.primary_providers = ["exa_api", "brave_api", "tavily", "exa_mcp"];
			await expect(runtime.search(params, {})).resolves.toMatchObject({ details: { status: "success", providers: ["exa_api"] } });
		} finally { gate.release(); }
		await expect(first).resolves.toMatchObject({ details: { status: "success", providers: ["brave_api"] } });
		for (const id of search.primary_providers) search[id].enabled = false;
		await expect(runtime.search(params, {})).resolves.toMatchObject({
			details: { status: "failed", error: { code: "NO_PROVIDER_AVAILABLE" }, attempts: [] },
		});
		expect(http).toHaveBeenCalledTimes(2);
	});

	it("TinyFish 与主引擎汇总，规范化去重、域名过滤和两层条数限制贯穿真实适配", async () => {
		const search = mockConfig().websearch;
		search.brave_api.max_results = 2;
		search.tinyfish.api_key = "$TINYFISH_API_KEY";
		search.tinyfish.max_results = 3;
		process.env.TINYFISH_API_KEY = "tinyfish-key";
		http.mockImplementation(async (url, init) => {
			if (url.hostname === "api.search.brave.com") {
				expect(url.searchParams.get("count")).toBe("2");
				return apiResponse("brave_api", [
					{ title: "Primary A", url: "https://example.com/a" },
					{ title: "Primary B", url: "https://example.com/b" },
					{ title: "Primary overflow", url: "https://example.com/primary-overflow" },
				]);
			}
			expect(url.hostname).toBe("api.search.tinyfish.ai");
			expect(init.headers["X-API-Key"]).toBe("tinyfish-key");
			expect(url.searchParams.get("include_domains")).toBe("example.com");
			return apiResponse("tinyfish", [
				{ title: "Excluded", url: "https://excluded.test/" },
				{ title: "Duplicate", url: "https://example.com/b?utm_source=tinyfish#top" },
				{ title: "Aux C", url: "https://example.com/c", snippet: "example snippet" },
				{ title: "Aux D", url: "https://example.com/d" },
				{ title: "Aux overflow", url: "https://example.com/aux-overflow" },
			]);
		});
		await expect(trackRuntime().search({ query: "site:example.com example", limit: 3 }, {}))
			.resolves.toMatchObject({ details: { status: "success", providers: ["brave_api", "tinyfish"], results: [
				{ rank: 1, title: "Primary A", provider: "brave_api" },
				{ rank: 2, title: "Primary B", provider: "brave_api" },
				{ rank: 3, title: "Aux C", provider: "tinyfish", snippet: "example snippet" },
			], attempts: [{ role: "primary", result_count: 2 }, { role: "auxiliary", result_count: 3 }] } });
		expect(http).toHaveBeenCalledTimes(2);
	});

	it("响应先按域名过滤再截取 limit，不因前排被排除而误判为空", async () => {
		mockConfig();
		http.mockResolvedValue(apiResponse("brave_api", [
			{ title: "Excluded", url: "https://example.org/" },
			{ title: "Allowed", url: "https://docs.example.com/" },
		]));
		await expect(trackRuntime().search({ query: "site:example.com 文档", limit: 1 }, {})).resolves.toMatchObject({
			details: { status: "success", providers: ["brave_api"], results: [{ rank: 1, title: "Allowed", url: "https://docs.example.com/" }] },
		});
		expect(http).toHaveBeenCalledOnce();
	});

	it("失败请求不污染后续搜索，未调用时不发起网络请求", async () => {
		mockConfig();
		http.mockRejectedValueOnce(new Error("connection refused")).mockResolvedValue(searchResponse("brave_api"));
		const runtime = trackRuntime();
		expect(http).not.toHaveBeenCalled();
		await expect(runtime.search(params, {})).resolves.toMatchObject({ details: { status: "failed" } });
		await expect(runtime.search(params, {})).resolves.toMatchObject({ details: { status: "success" } });
		expect(http).toHaveBeenCalledTimes(2);
	});

	it("关闭会等待已开始的请求再释放 dispatcher", async () => {
		const gate = requestGate();
		http.mockImplementation(async () => {
			await gate.wait();
			return httpResponse(200, "done");
		});
		const runtime = trackRuntime();
		const result = runtime.fetch({ url: "https://example.com/" }, textOnly);
		await gate.started;
		const dispatcher = http.mock.calls[0]?.[1].dispatcher;
		const closing = runtime.close();
		try {
			await setImmediate();
			expect(dispatcher?.closed).toBe(false);
		} finally {
			gate.release();
		}
		await expect(result).resolves.toMatchObject({ details: { status: "success" } });
		await closing;
		expect(dispatcher?.destroyed).toBe(true);
	});

	it("网络配置变化时切换 dispatcher，相同配置复用并在关闭时全部释放", async () => {
		const configPath = configFile("web-tools");
		await writeFile(configPath, '{ "network": { "proxy": { "enabled": false } } }');
		const runtime = trackRuntime();
		await runtime.fetch({ url: "https://example.com/one" }, textOnly);
		await writeFile(configPath, '{ "network": { "proxy": { "enabled": true, "http_proxy": "http://127.0.0.1:7890" } } }');
		await runtime.fetch({ url: "https://example.com/two" }, textOnly);
		await runtime.fetch({ url: "https://example.com/three" }, textOnly);
		const [first, second, third] = http.mock.calls.map(([, init]) => init.dispatcher);
		expect(first).not.toBe(second);
		expect(second).toBe(third);
		await runtime.close();
		expect(first?.destroyed).toBe(true);
		expect(second?.destroyed).toBe(true);
	});

	it("并发相同查询合并，不同查询独立请求，完成结果不缓存", async () => {
		const release = Promise.withResolvers<void>();
		http.mockImplementation(async () => { await release.promise; return searchResponse("brave_api"); });
		const runtime = trackRuntime();
		const firstUpdate = vi.fn();
		const sameUpdate = vi.fn();
		const pending = Promise.all([
			runtime.search({ ...params }, { onUpdate: firstUpdate }),
			runtime.search({ ...params }, { onUpdate: sameUpdate }),
			runtime.search({ query: "official pi reference", limit: 1 }, {}),
		]);
		try {
			await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
		} finally { release.resolve(); }
		const results = await pending;
		expect(results.every((result) => result.details.status === "success")).toBe(true);
		for (const onUpdate of [firstUpdate, sameUpdate]) {
			expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ details: { status: "progress", phase: "parsing" } }));
		}
		expect(http).toHaveBeenCalledTimes(2);
		await expect(runtime.search(params, {}))
			.resolves.toMatchObject({ details: { status: "success" } });
		expect(http).toHaveBeenCalledTimes(3);
	});

	it("API key 热更新不干扰旧请求，相同查询使用新配置另行执行", async () => {
		process.env.BRAVE_SEARCH_API_KEY = "old-key";
		const gate = requestGate();
		const keys: string[] = [];
		http.mockImplementation(async (_url, init) => {
			const key = init.headers["X-Subscription-Token"];
			if (key === undefined) throw new Error("unexpected provider");
			keys.push(key);
			if (key === "old-key") await gate.wait();
			return searchResponse("brave_api");
		});
		const runtime = trackRuntime();
		const first = runtime.search(params, {});
		await gate.started;
		try {
			process.env.BRAVE_SEARCH_API_KEY = "new-key";
			await expect(runtime.search(params, {})).resolves.toMatchObject({ details: { status: "success", providers: ["brave_api"] } });
			expect(keys).toEqual(["old-key", "new-key"]);
		} finally {
			gate.release();
		}
		await expect(first).resolves.toMatchObject({ details: { status: "success", providers: ["brave_api"] } });
	});

	it("网络配置热更新不会合并到旧网络上的同名搜索", async () => {
		const config = mockConfig();
		const gate = requestGate();
		http.mockImplementation(async () => {
			await gate.wait();
			return searchResponse("brave_api");
		});
		const runtime = trackRuntime();
		const first = runtime.search(params, {});
		await gate.started;
		config.network.fake_ip_ranges = ["198.18.0.0/16"];
		const second = runtime.search(params, {});
		try {
			await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
			const [before, after] = http.mock.calls.map(([, init]) => init.dispatcher);
			expect(before).not.toBe(after);
		} finally { gate.release(); }
		await expect(Promise.all([first, second])).resolves.toHaveLength(2);
	});

	it("配置损坏时 fetch 和 search 返回 CONFIG_ERROR，修复后可继续使用", async () => {
		const configPath = configFile("web-tools");
		await writeFile(configPath, "{");
		const runtime = trackRuntime();
		const results = await Promise.all([
			runtime.search({ query: "pi" }, {}),
			runtime.fetch({ url: "https://example.com/" }, textOnly),
		]);
		for (const result of results) {
			expect(result.details).toMatchObject({ status: "failed", error: { code: "CONFIG_ERROR" } });
		}
		expect(http).not.toHaveBeenCalled();
		await writeFile(configPath, "{}");
		await expect(runtime.fetch({ url: "https://example.com/" }, textOnly)).resolves.toMatchObject({ details: { status: "success" } });
	});
});

function trackRuntime(): WebToolsRuntime {
	const runtime = createWebToolsRuntime();
	runtimes.push(runtime);
	return runtime;
}

function searchResponse(provider: ApiProvider) {
	return apiResponse(provider, [{ title: "Official Pi docs", url: "https://example.com/pi" }]);
}
