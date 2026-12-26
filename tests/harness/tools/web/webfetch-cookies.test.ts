import { chmod, utimes, writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultCookiePath } from "../../../../src/harness/tools/web/config.ts";
import { createWebFetchRuntime } from "../../../../src/harness/tools/web/fetch/webfetch-runtime.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { textOnly } from "./fetch-fixture.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";

const configFile = useTestConfigs();
const http = vi.fn<WebHttpFetch>();
const origin = "http://example.com/";
let file: string;
let runtime: ReturnType<typeof createWebFetchRuntime>;

beforeEach(async () => {
	file = defaultCookiePath();
	await writeFile(file, ".example.com\tTRUE\t/\tFALSE\t0\ta\t1\n", { mode: 0o600 });
	http.mockReset().mockImplementation(async (_url, init) => httpResponse(200, init.headers.Cookie ?? "guest"));
	runtime = createWebFetchRuntime(() => http);
	return runtime.close;
});

function read(url = origin) {
	return runtime.fetch({ url }, textOnly);
}

describe("webfetch cookies", () => {
	it("按精确域名和通配符黑名单过滤实际请求中的 Cookie", async () => {
		const cookies = { enabled: true, blacklist: ["docs.example.com", "*.private.example.com"] };
		await writeFile(configFile("web-tools"), JSON.stringify({ webfetch: { cookies } }));
		for (const [host, allowed] of [["docs.example.com", false], ["www.docs.example.com", true],
			["private.example.com", true], ["www.private.example.com", false]] as const) {
			const page = await read(`https://${host}/`);
			expect(page.content).toContain(allowed ? "a=1" : "guest");
			expect(page.details).toMatchObject({ authenticated: allowed });
		}
	});

	it("解析 Netscape 和 HttpOnly 行，并按 domain/path/secure 匹配", async () => {
		await writeFile(file, [
			"# Netscape HTTP Cookie File",
			".example.com\tTRUE\t/docs\tTRUE\t0\tsid\tsecret",
			"#HttpOnly_example.com\tFALSE\t/\tFALSE\t0\thost\tvalue",
		].join("\n"));
		for (const [url, cookie] of [["https://a.example.com/docs/page", "sid=secret"], [origin, "host=value"],
			["http://a.example.com/docs", "guest"], ["https://a.example.com/", "guest"], ["https://other.com/docs", "guest"]] as const) {
			expect((await read(url)).content, url).toContain(cookie);
		}
	});

	it("重定向立即使用新 Cookie，最终响应只更新内存，文件变化后重新加载", async () => {
		http.mockResolvedValueOnce(httpResponse(302, "", { location: "/final", "set-cookie": "b=2; Path=/" }))
			.mockResolvedValueOnce(httpResponse(200, "ok", { "set-cookie": "c=3; Path=/" }));
		expect((await read()).details.status).toBe("success");
		expect(http.mock.calls[1]?.[1].headers.Cookie).toBe("a=1; b=2");
		expect((await read()).content).toContain("a=1; b=2; c=3");
		const later = new Date(Date.now() + 2000);
		await writeFile(file, ".example.com\tTRUE\t/\tFALSE\t0\ta\t3\n");
		await utimes(file, later, later);
		await read();
		expect(http.mock.lastCall?.[1].headers.Cookie).toBe("a=3");
	});

	it("跳过图片正文时保存 Cookie，正文超限时不保存", async () => {
		http.mockResolvedValueOnce(httpResponse(200, "", { "content-type": "image/png", "set-cookie": "b=2" }))
			.mockResolvedValueOnce(httpResponse(200, "", { "content-length": "10485761", "set-cookie": "c=3" }));
		expect((await read()).details).toMatchObject({ status: "success", downloaded_bytes: 0 });
		expect((await read()).details).toMatchObject({ error: { code: "RESPONSE_TOO_LARGE" } });
		await read();
		expect(http.mock.lastCall?.[1].headers.Cookie).toBe("a=1; b=2");
	});

	it.skipIf(process.platform === "win32")("Cookie 文件权限不安全时拒绝请求", async () => {
		await chmod(file, 0o644);
		expect((await read()).details).toMatchObject({ status: "failed", error: { code: "COOKIE_ERROR" } });
		expect(http).not.toHaveBeenCalled();
	});
});
