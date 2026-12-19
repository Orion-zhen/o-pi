import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { beforeEach, expect, it, vi } from "vitest";
import * as host from "../../../../src/harness/platform/process/host-services.ts";
import { preflightWebFetch } from "../../../../src/harness/tools/web/fetch/approval-preflight.ts";
import { approved, listen, useWebTools } from "./tool-fixture.ts";

const { configure, execute } = useWebTools();
let origin: string;

beforeEach(async () => {
	const pdf = await readFile(new URL("../files/fixtures/read/two-page.pdf", import.meta.url));
	const image = createCanvas(10, 10).toBuffer("image/png");
	const port = await listen(createServer((request, response) => {
		const pathname = new URL(request.url ?? "/", origin).pathname;
		if (pathname === "/search") response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ grounding: { generic: [
			{ title: "Pi", url: "https://pi.dev/", snippets: ["Pi SDK documentation"] },
			{ title: "Pi guide", url: "https://example.org/pi", snippets: ["Pi examples"] },
		] } }));
		else if (pathname === "/image") response.writeHead(200, { "content-type": "image/png" }).end(image);
		else if (pathname === "/pdf") response.writeHead(200, { "content-type": "application/pdf" }).end(pdf);
		else if (pathname === "/redirect") response.writeHead(302, { location: "http://127.0.0.1:8080/private?token=sample" }).end();
		else response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("Alpha needle Ω\n");
	}));
	origin = `http://127.0.0.1:${port}`;
	await configure({
		network: { proxy: { enabled: true, http_proxy: origin } },
		websearch: {
			brave_api: { endpoint: "http://1.1.1.1/search", api_key: "fixture" },
			exa_api: { enabled: false }, tavily: { enabled: false }, anysearch: { enabled: false },
			exa_mcp: { enabled: false }, tinyfish: { enabled: false },
		},
		webfetch: { media: { mode: "on" }, cookies: { enabled: false } },
	});
});

it("网页搜索经过真实 HTTP 边界，脚本结果只保留检索证据", async () => {
	const result = await execute("websearch", { query: "Pi", limit: 2 });
	expect(result.isError).toBe(false);
	expect(result.structuredContent).toEqual({ results: [
		{ title: "Pi", url: "https://pi.dev/", snippet: "Pi SDK documentation" },
		{ title: "Pi guide", url: "https://example.org/pi", snippet: "Pi examples" },
	] });
});

it("回环直连不复用代理快照，系统切换代理后不能复用直连授权", async () => {
	const url = `${origin}/text`;
	expect((await execute("webfetch", await approved(url))).details).toMatchObject({ snapshot: "created" });
	await configure({ webfetch: { media: { mode: "on" } } });
	const resolveProxy = vi.fn<host.HostServices["resolveProxy"]>().mockResolvedValue(undefined);
	using _services = vi.spyOn(host, "hostServices", "get").mockReturnValue({ spawnAgent: vi.fn(), resolveProxy });
	const direct = await execute("webfetch", await approved(url, { offset: 1 }));
	expect(direct.details).toMatchObject({ status: "success", snapshot: "refetched" });
	expect(direct.content[0]?.text).toContain("needle Ω");
	const params = await approved(url);
	resolveProxy.mockResolvedValue(origin);
	expect((await execute("webfetch", params)).details).toMatchObject({ error: { code: "BLOCKED_ADDRESS" } });
	expect(await preflightWebFetch(params)).toMatchObject({ target: { scope: "private" } });
});

it("私网授权只对本次调用生效，未授权的续读不能取得快照", async () => {
	const params = await approved(`${origin}/text`, { find: "NEEDLE", offset: 0 });
	const result = await execute("webfetch", params);
	expect(result.isError).toBe(false);
	expect(result.content[0]?.text).toContain("needle Ω");
	expect((await execute("webfetch", { ...params })).details).toMatchObject({ error: { code: "BLOCKED_ADDRESS" } });
});

it("私网授权不能跟随重定向跨端口，失败结果隐藏敏感参数", async () => {
	const result = await execute("webfetch", await approved(`${origin}/redirect`));
	expect(result.isError).toBe(true);
	expect(result.details).toMatchObject({ error: { code: "BLOCKED_ADDRESS" }, final_url: "http://127.0.0.1:8080/private?token=REDACTED" });
	expect(JSON.stringify(result)).not.toContain("sample");
});

it.each([false, true])("图片按模型能力返回，PDF 页码与页面图片对应：%s", async (vision) => {
	const image = await execute("webfetch", await approved(`${origin}/image`), vision);
	expect(image.content.filter((block) => block.type === "image")).toHaveLength(vision ? 1 : 0);
	const pdf = await execute("webfetch", await approved(`${origin}/pdf`, { mode: "image", pages: "2" }), vision);
	expect(pdf.isError).toBe(!vision);
	if (vision) {
		expect(pdf.content.map((block) => block.type)).toEqual(["text", "text", "image"]);
		expect(pdf.content[2]?.mimeType).toBe("image/png");
	}
});
