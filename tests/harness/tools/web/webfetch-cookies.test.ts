import { chmod, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { NetscapeCookieStore } from "../../../../src/harness/tools/web/fetch/cookie-store.ts";
import { createWebFetchRuntime } from "../../../../src/harness/tools/web/fetch/webfetch-runtime.ts";
import { defaultWebToolsConfig } from "./config-fixture.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-web-cookies-");
preserveEnv("PI_CODING_AGENT_DIR");

describe("webfetch cookies", () => {
	it("按精确域名和通配符黑名单过滤实际请求中的 Cookie", async () => {
		process.env.PI_CODING_AGENT_DIR = temp.path;
		await writeFile(path.join(temp.path, "cookies.txt"), ".example.com\tTRUE\t/\tTRUE\t0\tsid\tsecret\n", { mode: 0o600 });
		const config = defaultWebToolsConfig();
		config.webfetch.cookies = { enabled: true, blacklist: ["docs.example.com", "*.private.example.com"] };
		const runtime = createWebFetchRuntime({
			bindFetch: () => async (_url, init) => httpResponse(200, init.headers.Cookie ? "signed in" : "guest"),
			loadConfig: async () => config,
		});
		try {
			for (const [host, allowed] of [["docs.example.com", false], ["www.docs.example.com", true],
				["private.example.com", true], ["www.private.example.com", false]] as const) {
				const page = await runtime.fetch({ url: `https://${host}/` }, { acceptsImages: false });
				expect(page.content).toContain(allowed ? "signed in" : "guest");
				expect(page.details).toMatchObject({ authenticated: allowed });
			}
		} finally { await runtime.close(); }
	});

	it("解析 Netscape 和 HttpOnly 行，并按 domain/path/secure 匹配", async () => {
		const file = path.join(temp.path, "cookies.txt");
		await writeFile(
			file,
			[
				"# Netscape HTTP Cookie File",
				".example.com\tTRUE\t/docs\tTRUE\t0\tsid\tsecret",
				"#HttpOnly_example.com\tFALSE\t/\tFALSE\t0\thost\tvalue",
			].join("\n"),
		);
		if (process.platform !== "win32") await chmod(file, 0o600);
		const store = new NetscapeCookieStore(file);

		const docs = await store.getCookieAccess(new URL("https://a.example.com/docs/page"));
		expect("header" in docs ? docs.header : "").toContain("sid=secret");

		const hostOnly = await store.getCookieAccess(new URL("http://example.com/"));
		expect("header" in hostOnly ? hostOnly.header : "").toContain("host=value");

		const crossDomain = await store.getCookieAccess(new URL("https://other.com/docs"));
		expect(crossDomain).toEqual({});
	});

	it("Set-Cookie 只更新内存，文件变更后按磁盘重新加载", async () => {
		const file = path.join(temp.path, "cookies.txt");
		await writeFile(file, ".example.com\tTRUE\t/\tFALSE\t0\ta\t1\n");
		if (process.platform !== "win32") await chmod(file, 0o600);
		const store = new NetscapeCookieStore(file);
		await store.storeFromResponse(new URL("http://example.com/"), [";", "wrong=domain; Domain=com", "b=2; Path=/"]);
		expect(await store.getCookieAccess(new URL("http://example.com/"))).toEqual({ header: "a=1; b=2" });

		const later = new Date(Date.now() + 2000);
		await writeFile(file, ".example.com\tTRUE\t/\tFALSE\t0\ta\t3\n");
		await utimes(file, later, later);
		const reloaded = await store.getCookieAccess(new URL("http://example.com/"));
		expect("header" in reloaded ? reloaded.header : "").toContain("a=3");
		expect("header" in reloaded ? reloaded.header : "").not.toContain("b=2");
	});

	it.skipIf(process.platform === "win32")("Cookie 文件权限不安全时 fail closed", async () => {
		const file = path.join(temp.path, "cookies.txt");
		await writeFile(file, ".example.com\tTRUE\t/\tFALSE\t0\ta\t1\n");
		await chmod(file, 0o644);
		expect(await new NetscapeCookieStore(file).getCookieAccess(new URL("http://example.com/"))).toMatchObject({
			status: "failed",
			error: { code: "COOKIE_ERROR" },
		});
	});
});
