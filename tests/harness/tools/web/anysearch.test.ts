import { setTimeout as delay } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";

import { httpResponse } from "../../../helpers/http.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";
import { apiResponse, requestGate, useWebSearch } from "./search-fixture.ts";

preserveEnv("ANYSEARCH_API_KEY");
const fixture = useWebSearch(config => {
	delete process.env.ANYSEARCH_API_KEY;
	for (const id of config.primary_providers) config[id].enabled = false;
	config.tinyfish.enabled = false;
});
const { fetchImpl } = fixture;
const rows = [{ title: "Pi docs", url: "https://example.com/docs", content: "Pi reference", snippet: "Pi summary" }];
const response = () => apiResponse("anysearch", rows);
const search = (limit = 8) => fixture.runtime.search({ query: "site:example.com Pi", limit }, {});

beforeEach(() => { fetchImpl.mockImplementation(async () => response()); });

describe("AnySearch 辅助搜索", () => {
	it.each(["", "  ", "$ANYSEARCH_API_KEY"])("凭据 %j 不可用时直接匿名访问", async (key) => {
		fixture.config.anysearch.api_key = key;
		await expect(search()).resolves.toMatchObject({ details: { status: "success", providers: ["anysearch"],
			results: [{ provider: "anysearch", snippet: "Pi reference\n\nPi summary" }],
			attempts: [{ provider: "anysearch", role: "auxiliary", status: "success" }] } });
		const [url, init] = fixture.singleRequest();
		expect(url.toString()).toBe("https://api.anysearch.com/v1/search");
		expect(init).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" } });
		expect(init.headers).not.toHaveProperty("Authorization");
		expect(JSON.parse(init.body ?? "null")).toEqual({
			query: "Pi site:example.com -site:csdn.com -site:gitcode.com", max_results: fixture.config.anysearch.max_results, format: "json",
		});
	});

	it.each(["literal-key", "$ANYSEARCH_API_KEY"])("凭据 %j 可用时发送 Bearer", async (key) => {
		fixture.config.anysearch.api_key = key;
		process.env.ANYSEARCH_API_KEY = "literal-key";
		await expect(search()).resolves.toMatchObject({ details: { status: "success" } });
		expect(fixture.singleRequest()[1].headers.Authorization).toBe("Bearer literal-key");
	});

	it.each([401, 402, 403])("密钥请求返回 %i 时只重试一次相同查询的匿名请求", async (status) => {
		fixture.config.anysearch.api_key = "bad-key";
		fetchImpl.mockResolvedValueOnce(httpResponse(status, '{"code":-1,"message":"unavailable"}'));
		await expect(search()).resolves.toMatchObject({ details: { status: "success", providers: ["anysearch"] } });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		const [first, second] = fetchImpl.mock.calls;
		expect(first?.[1].headers["Authorization"]).toBe("Bearer bad-key");
		expect(second?.[1].headers).not.toHaveProperty("Authorization");
		expect(second?.[1].body).toBe(first?.[1].body);
	});

	it("匿名额度耗尽不继续重试，也不泄漏响应中的自动生成凭据", async () => {
		fixture.config.anysearch.api_key = "bad-key";
		fetchImpl.mockImplementation(async () => httpResponse(402, '{"code":-1,"message":"username=user password=secret api_key=generated-key"}'));
		const result = await search();
		expect(result).toMatchObject({ details: { status: "failed", error: { code: "QUOTA_EXHAUSTED" }, http_status: 402 } });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		for (const secret of ["bad-key", "password", "secret", "generated-key"]) expect(JSON.stringify(result)).not.toContain(secret);
	});

	it.each([429, 503])("密钥请求返回 %i 时不切换匿名访问", async (status) => {
		fixture.config.anysearch.api_key = "key";
		fetchImpl.mockImplementation(async () => httpResponse(status, "failed"));
		await expect(search()).resolves.toMatchObject({ details: { status: "failed", http_status: status } });
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it("连接失败不切换匿名访问，错误中的密钥被脱敏", async () => {
		fixture.config.anysearch.api_key = "secret-key";
		fetchImpl.mockRejectedValue(new Error("failed secret-key"));
		const result = await search();
		expect(result).toMatchObject({ details: { error: { code: "CONNECTION_FAILED" } } });
		expect(JSON.stringify(result)).not.toContain("secret-key");
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it("认证请求被取消时不启动匿名重试", async () => {
		fixture.config.anysearch.api_key = "key";
		const controller = new AbortController();
		fetchImpl.mockImplementation(async () => { controller.abort(); return httpResponse(401, "invalid key"); });
		await expect(fixture.runtime.search({ query: "Pi" }, { signal: controller.signal }))
			.resolves.toMatchObject({ details: { error: { code: "ABORTED" } } });
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it.each(["provider", "total"] as const)("匿名重试不重置 %s 超时预算", async (budget) => {
		fixture.config.anysearch.api_key = "key";
		if (budget === "provider") fixture.config.anysearch.timeout_seconds = 1;
		else fixture.config.total_deadline_seconds = 1;
		fetchImpl.mockImplementation(async (_url, init) => {
			await delay(650, undefined, { signal: init.signal });
			return init.headers["Authorization"] === undefined ? response() : httpResponse(401, "invalid key");
		});
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "TIMEOUT" } } });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it("禁用后不请求，最多向 API 请求 10 条", async () => {
		fixture.config.anysearch.enabled = false;
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "NO_PROVIDER_AVAILABLE" } } });
		expect(fetchImpl).not.toHaveBeenCalled();
		fixture.config.anysearch.enabled = true;
		fixture.config.anysearch.max_results = 10;
		await search(20);
		expect(JSON.parse(fetchImpl.mock.calls[0]?.[1].body ?? "null")).toMatchObject({ max_results: 10 });
	});

	it("匿名请求在途时配置密钥，同名搜索使用新凭据独立请求", async () => {
		const gate = requestGate();
		fetchImpl.mockImplementation(async (_url, init) => {
			if (init.headers["Authorization"] === undefined) await gate.wait();
			return response();
		});
		const first = search();
		await gate.started;
		try {
			process.env.ANYSEARCH_API_KEY = "new-key";
			await expect(search()).resolves.toMatchObject({ details: { status: "success" } });
			expect(fetchImpl).toHaveBeenCalledTimes(2);
			expect(fetchImpl.mock.calls[1]?.[1].headers["Authorization"]).toBe("Bearer new-key");
		} finally { gate.release(); }
		await expect(first).resolves.toMatchObject({ details: { status: "success" } });
	});

	it("与主结果汇总，域名过滤、去重和条数限制沿用路由规则", async () => {
		fixture.config.brave_api.enabled = true;
		fixture.config.brave_api.api_key = "brave-key";
		fixture.config.brave_api.max_results = 1;
		fetchImpl.mockImplementation(async (url) => url.hostname === "api.search.brave.com"
			? apiResponse("brave_api", rows)
			: apiResponse("anysearch", [
				{ title: "Excluded", url: "https://excluded.test/" },
				{ title: "Duplicate", url: "https://example.com/docs?utm_source=anysearch#top" },
				{ title: "Auxiliary", url: "https://example.com/extra", snippet: "Pi extra" },
				{ title: "Overflow", url: "https://example.com/overflow" },
			]));
		await expect(search(2)).resolves.toMatchObject({ details: { providers: ["brave_api", "anysearch"], results: [
			{ rank: 1, provider: "brave_api", url: "https://example.com/docs" },
			{ rank: 2, provider: "anysearch", url: "https://example.com/extra", snippet: "Pi extra" },
		] } });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it("无标题结果使用 URL，保留单独的 snippet，空响应返回无可用结果", async () => {
		fetchImpl.mockResolvedValueOnce(apiResponse("anysearch", [
			{ title: "", url: "https://example.com/", snippet: "Pi snippet" },
		]));
		await expect(search()).resolves.toMatchObject({ details: { status: "success", results: [{ title: "https://example.com/", snippet: "Pi snippet" }] } });
		fetchImpl.mockResolvedValueOnce(apiResponse("anysearch", []));
		await expect(search()).resolves.toMatchObject({ details: { error: { code: "NO_PROVIDER_AVAILABLE" }, attempts: [{ result_count: 0 }] } });
	});

	it("HTTP 成功但业务返回错误时，不当作空结果或泄漏响应内容", async () => {
		fetchImpl.mockResolvedValueOnce(httpResponse(200, '{"code":-1,"message":"private diagnostic"}'));
		const result = await search();
		expect(result).toMatchObject({ details: { status: "failed", error: { code: "PARSE_FAILED" } } });
		expect(JSON.stringify(result)).not.toContain("private diagnostic");
	});
});
