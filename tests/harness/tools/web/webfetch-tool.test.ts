import { describe, expect, it, vi } from "vitest";

import type { WebFetchOmission, WebFetchResult } from "../../../../src/harness/tools/web/core/types.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { httpResponse, redirectResponse } from "../../../helpers/http.ts";
import { expectFailure, fetchPage, imageStream, type MediaMode, nextOffset, type PageOptions, type PageSource, success } from "./fetch-fixture.ts";

const START = "https://example.com/start";
const POST = "https://example.com/post";
const DIRECT = "https://example.com/direct.png";
const PRIMARY_IMAGE_HTML = '<main><h1>Image post</h1><img src="/post.png" alt="A detailed primary post image"></main>';
const PNG_BYTES = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);

function page(url: string, source: PageSource, options?: PageOptions) {
	const fixture = fetchPage(url, source, { mediaMode: "on", acceptsImages: false, ...options });
	fixture.webfetch.limits.default_output_chars = 1000;
	return fixture;
}

function illustratedPage(mediaMode: MediaMode, url = POST, html = PRIMARY_IMAGE_HTML) {
	return page(url, async (target) => target.pathname.endsWith(".png")
		? httpResponse(200, PNG_BYTES, { "content-type": "image/png" })
		: httpResponse(200, html, { "content-type": "text/html" }), { mediaMode, acceptsImages: true });
}

function expectPrimaryMediaOmission(
	result: WebFetchResult,
	reason: WebFetchOmission["reason"],
	media = { discovered: 1, returned: 0 },
) {
	expect(result.details).toMatchObject({
		status: "success", completeness: "partial", omissions: [{ kind: "primary_media", reason }], media,
	});
}

describe("webfetch tool", () => {
	it("为展开 Widget 保留最多 40 行、6000 字符的正文预览", async () => {
		const body = Array.from({ length: 50 }, (_, index) => `line-${index.toString().padStart(2, "0")} ${"x".repeat(200)}`).join("\n");
		const { preview } = success(await page("https://example.com/preview", body).read());
		expect(preview).toContain("line-20");
		expect(preview).not.toContain("line-40");
		expect(preview).toHaveLength(6000);
	});

	it("返回 next_offset，等价 URL 复用快照续读", async () => {
		const { read, requests } = page("https://example.com/page", `${"a".repeat(900)}\n${"b".repeat(900)}`);
		const first = await read({ url: "https://EXAMPLE.com:443/page" });
		expect(first.details).toMatchObject({ status: "success", range: { has_more: true }, completeness: "complete", omissions: [] });
		expect(first.content).toContain('next="');
		expect(first.content).not.toContain("partial=");

		const second = await read({ offset: nextOffset(first) });
		expect(second.details).toMatchObject({
			status: "success", snapshot: "hit", range: { has_more: false },
			scope: "static_response", page_kind: "generic", text_source: "body", completeness: "complete", omissions: [],
		});
		expect(second.content).not.toContain("partial=");
		expect(requests).toEqual(["https://example.com/page"]);
	});

	it("分页缓存按最近读取淘汰，并在过期后重新下载", async () => {
		using clock = vi.spyOn(Date, "now").mockReturnValue(0);
		const { read, requests } = page("https://example.com/a", "a stable page body");
		const names = ["a", "b", ...Array.from({ length: 30 }, (_, index) => `extra-${index}`)];
		const load = (name: string, offset = 0) => read({ url: `https://example.com/${name}`, offset });
		for (const name of names) await load(name);
		await expect(load("a", 2)).resolves.toMatchObject({ details: { snapshot: "hit" } });
		await load("c");
		await expect(load("b", 2)).resolves.toMatchObject({ details: { snapshot: "refetched" } });
		clock.mockReturnValue(10 * 60 * 1000 + 1);
		await expect(load("a", 2)).resolves.toMatchObject({ details: { snapshot: "refetched" } });
		expect(requests).toEqual([...names, "c", "b", "a"].map(name => `https://example.com/${name}`));
	});

	it("解码后超过缓存字节预算的页面仍可读取，但后续分页重新下载", async () => {
		const size = 24 * 1024 * 1024;
		const { webfetch, read, requests } = page("https://example.com/large", async () =>
			httpResponse(200, Buffer.alloc(size, 0x80), { "content-type": "text/plain; charset=windows-1252" }));
		webfetch.limits.response_bytes = 25 * 1024 * 1024;
		await read();
		expect((await read({ offset: size - 100 })).details).toMatchObject({ status: "success", snapshot: "refetched" });
		expect(requests).toHaveLength(2);
	});

	it("offset 超过正文长度时从正文末尾返回空结果", async () => {
		const result = await page("https://example.com/short", "short body").read({ offset: 1000 });
		expect(success(result).range).toMatchObject({ start: 10, end: 10, total: 10, has_more: false });
	});

	it("整个 redirect 链和正文读取共享一个 deadline，并区分用户取消", async () => {
		let calls = 0;
		const cancel = vi.fn(async () => undefined);
		const hanging = {
			getReader: () => ({ read: () => new Promise<never>(() => undefined), cancel }),
			cancel: async () => undefined,
		};
		const { webfetch, read } = page(START, async () => {
			calls += 1;
			if (calls === 1) await new Promise<void>((resolve) => setTimeout(resolve, 600));
			return calls < 3 ? redirectResponse(`/step-${calls}`) : { status: 200, statusText: "OK", headers: new Headers({ "content-type": "text/plain" }), body: hanging };
		});
		webfetch.timeout_seconds = 1;
		vi.useFakeTimers();
		try {
			const pending = read();
			await vi.advanceTimersByTimeAsync(1000);
			expect((await pending).details).toMatchObject({ status: "failed", error: { code: "TIMEOUT" }, redirect_count: 2 });
			expect(calls).toBe(3);
			expect(cancel).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}

		const userAbort = new AbortController();
		const cancellable = page(START, async (_url, init) => {
			if (init.signal.aborted) throw new Error("aborted");
			return { status: 200, statusText: "OK", headers: new Headers(), body: hanging };
		});
		cancellable.context.signal = userAbort.signal;
		const cancelled = cancellable.read();
		userAbort.abort();
		expectFailure(await cancelled, "ABORTED");
	});

	it("redirect body 和超限 reader 的 cleanup 失败不会覆盖主结果", async () => {
		const fail = async () => { throw new Error("cleanup failed"); };
		const fetch = vi.fn<WebHttpFetch>().mockResolvedValueOnce(redirectResponse("/final", {
			getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), cancel: async () => undefined }),
			cancel: fail,
		})).mockResolvedValue(httpResponse(200, "ok"));
		expect((await page(START, fetch).read()).details.status).toBe("success");

		const { webfetch, read } = page("https://example.com/big", async () => ({
			status: 200, statusText: "OK", headers: new Headers({ "content-type": "text/plain" }),
			body: {
				getReader: () => ({ read: async () => ({ done: false as const, value: new Uint8Array(65537) }), cancel: fail }),
				cancel: async () => undefined,
			},
		}));
		webfetch.limits.response_bytes = 65536;
		expectFailure(await read(), "RESPONSE_TOO_LARGE");
	});

	it.each([
		["http://127.0.0.1/private?token=test-secret", "BLOCKED_ADDRESS", "http://127.0.0.1/private?token=REDACTED"],
		["https://demo:test-secret@example.com/", "INVALID_URL", undefined],
		["http://[invalid/?token=test-secret", "INVALID_URL", undefined],
	] as const)("拒绝跳转且只记录安全的目标地址：%s", async (location, code, finalUrl) => {
		const fetch = vi.fn<WebHttpFetch>().mockResolvedValue(redirectResponse(location));
		const result = await page(START, fetch).read();
		expect(result.details).toMatchObject({ status: "failed", error: { code }, requested_url: START, http_status: 302, redirect_count: 1 });
		if (finalUrl === undefined) expect(result.details).not.toHaveProperty("final_url");
		else expect(result.details.final_url).toBe(finalUrl);
		expect(JSON.stringify(result)).not.toContain("test-secret");
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("HTTP 错误返回响应预览", async () => {
		const forbidden = await page("https://example.com/private", async () => httpResponse(403, "denied")).read();
		expect(forbidden.details).toMatchObject({ status: "failed", error: { code: "HTTP_ERROR" }, response_preview: "denied" });
	});

	it("正文预算由运行时配置控制", async () => {
		const { webfetch, read } = page("https://example.com/", "x".repeat(3000));
		webfetch.limits.default_output_chars = 2000;
		expect((await read()).details).toMatchObject({ status: "success", range: { end: 2000, total: 3000, next_offset: 2000 } });
	});

	it("媒体主导 HTML 向支持图像的模型返回一张经过嗅探的主图", async () => {
		const fetch = vi.fn<WebHttpFetch>(async (url) => url.pathname === "/post.png"
			? httpResponse(200, PNG_BYTES, { "content-type": "application/octet-stream" })
			: httpResponse(200, PRIMARY_IMAGE_HTML, { "content-type": "text/html" }));
		const result = await page(POST, fetch, { acceptsImages: true }).read();
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch.mock.calls[1]?.[1].headers.Accept).toContain("image/png");
		expect(result.details).toMatchObject({
			status: "success", completeness: "complete", omissions: [], media: { discovered: 1, returned: 1 },
		});
		expect(result.media).toHaveLength(1);
		expect(result.media?.[0]).toMatchObject({ mimeType: "image/png" });
		expect(result.media?.[0]?.data).toEqual(Uint8Array.from(PNG_BYTES));
		expect(JSON.stringify(result.details)).not.toContain('"data"');
	});

	it.each([
		["模型不支持图像", false, "on"],
		["media.mode=off", true, "off"],
	] as const)("%s 时不下载主图", async (_, acceptsImages, mode) => {
		const { read, requests } = page(POST, PRIMARY_IMAGE_HTML, { contentType: "text/html", acceptsImages, mediaMode: mode });
		const result = await read();
		expect(requests).toHaveLength(1);
		if (!acceptsImages) expectPrimaryMediaOmission(result, "model_no_image_input");
		else expect(result.details).toMatchObject({ status: "success", completeness: "complete", omissions: [], media: { discovered: 0, returned: 0 } });
	});

	it.each(["auto", "on", "off"] as const)("media.mode=%s 控制默认图片直链和网页主图", async (mode) => {
		for (const url of [POST, DIRECT]) {
			const { read, requests } = illustratedPage(mode, url);
			const result = await read();
			expect(result.details, url).toMatchObject({ status: "success", media: { returned: mode === "on" ? 1 : 0 } });
			expect(requests, url).toHaveLength(url === POST && mode === "on" ? 2 : 1);
			if (mode !== "on") {
				expect(result.media, url).toBeUndefined();
				expect(result.content, url).not.toContain("partial=");
				if (url === DIRECT) expect(result.details).toMatchObject({ downloaded_bytes: 0 });
			}
		}
	});

	it.each(["auto", "on"] as const)("media.mode=%s 允许显式读取图片直链和网页主图", async (mode) => {
		const { read, requests } = illustratedPage(mode);
		for (const url of [DIRECT, POST]) {
			const result = await read({ url, mode: "image" });
			expect(result.details, url).toMatchObject({ status: "success", format: "image", media: { returned: 1 }, total_chars: 0 });
			expect(result.media?.[0]?.data, url).toEqual(Uint8Array.from(PNG_BYTES));
			expect(result.content, url).not.toContain("A detailed primary post image");
		}
		expect(requests).toEqual([DIRECT, POST, "https://example.com/post.png"]);
	});

	it("auto 的默认文本快照不会隐藏后续显式请求的网页主图", async () => {
		const { webfetch, read, requests } = illustratedPage("auto");
		expect((await read()).media).toBeUndefined();
		expect((await read({ mode: "image" })).media).toHaveLength(1);
		expect(requests).toEqual([POST, POST, "https://example.com/post.png"]);
		webfetch.media.mode = "off";
		expectFailure(await read({ mode: "image" }), "INVALID_ARGUMENT");
		expect(requests).toHaveLength(3);
	});

	it("显式网页图片读取保留锚点选区，没有主图时明确失败", async () => {
		const html = '<main><section id="chart"><img src="/chart.png" alt="Chart" width="800" height="600"></section><section id="plain"><p>Text only</p></section></main>';
		const { read, requests } = illustratedPage("auto", "https://example.com/page#chart", html);
		const selected = await read({ mode: "image" });
		expect(selected.details).toMatchObject({ status: "success", anchor: "chart", media: { returned: 1 } });
		expectFailure(await read({ url: "https://example.com/page#plain", mode: "image" }), "UNSUPPORTED_CONTENT_TYPE");
		expect(requests).toEqual(["https://example.com/page", "https://example.com/chart.png", "https://example.com/page"]);
	});

	it("直接图片响应复用已下载字节，不发起二次请求", async () => {
		const { read, requests } = page(DIRECT, PNG_BYTES, { contentType: "application/octet-stream", acceptsImages: true });
		const result = await read();
		expect(requests).toHaveLength(1);
		expect(result.details).toMatchObject({
			status: "success", scope: "static_response", page_kind: "image", text_source: "metadata", format: "image",
			completeness: "complete", omissions: [], media: { discovered: 1, returned: 1 },
		});
		expect(result.media?.[0]).toMatchObject({ mimeType: "image/png" });
		expect(result.media?.[0]?.data).toEqual(Uint8Array.from(PNG_BYTES));
	});

	it("模型不支持图像时根据响应头取消直接图片 body", async () => {
		const stream = imageStream("image/gif", async () => ({ done: false, value: Buffer.from("R0lGODlhAQABAAAAACw=", "base64") }));
		const { read, requests } = page("https://example.com/direct.gif", async () => stream.response);
		const result = await read();
		expect(requests).toHaveLength(1);
		expect(stream.read).not.toHaveBeenCalled();
		expect(stream.cancel).toHaveBeenCalledOnce();
		expect(result.media).toBeUndefined();
		expect(result.details).toMatchObject({ status: "success", format: "image", downloaded_bytes: 0 });
		expectPrimaryMediaOmission(result, "model_no_image_input");
	});

	const invalidImages = [
		{
			name: "声明与嗅探不匹配", url: "https://example.com/not-image.png",
			response: () => httpResponse(200, "not an image", { "content-type": "image/png" }),
			code: "UNSUPPORTED_CONTENT_TYPE", reason: "unsupported_media_type",
		},
		{
			name: "超过独立大小上限", url: "https://example.com/too-large.png",
			response: () => httpResponse(200, "short", { "content-type": "image/png", "content-length": "65537" }),
			code: "RESPONSE_TOO_LARGE", reason: "media_too_large",
		},
	] as const;

	it.each(invalidImages)("直接图片 $name 时拒绝返回", async ({ url, response, code }) => {
		const { webfetch, read } = page(url, async () => response(), { acceptsImages: true });
		if (code === "RESPONSE_TOO_LARGE") webfetch.media.response_bytes = 65536;
		const result = await read();
		expectFailure(result, code);
		expect(result.media).toBeUndefined();
	});

	it.each(invalidImages)("主图 $name 时报告遗漏且不返回字节", async ({ response, reason }) => {
		const fetch = vi.fn<WebHttpFetch>().mockResolvedValueOnce(httpResponse(200, PRIMARY_IMAGE_HTML, { "content-type": "text/html" }))
			.mockImplementation(async () => response());
		const { webfetch, read, requests } = page(POST, fetch, { acceptsImages: true });
		webfetch.media.response_bytes = 65536;
		const result = await read();
		expect(requests).toHaveLength(2);
		expect(result.media).toBeUndefined();
		expectPrimaryMediaOmission(result, reason);
	});

	it.each([false, true])("主图指向私网时保留正文且不访问目标，经过重定向：%s", async redirect => {
		const target = "http://127.0.0.1/private.png";
		const html = redirect ? PRIMARY_IMAGE_HTML : PRIMARY_IMAGE_HTML.replace("/post.png", target);
		const { read, requests } = page(POST, async url => url.pathname === "/post.png"
			? redirectResponse(target)
			: httpResponse(200, html, { "content-type": "text/html" }), { acceptsImages: true });
		const result = await read();
		expect(requests).toEqual(redirect ? [POST, "https://example.com/post.png"] : [POST]);
		expectPrimaryMediaOmission(result, "media_fetch_failed");
		expect(result.media).toBeUndefined();
	});

	it("视频页只下载 poster，不请求视频流并报告视频未返回", async () => {
		const html = `
			<html><head><meta property="og:type" content="video.other"></head>
			<body><main><h1>Video lesson</h1><video poster="/poster.png" src="/movie.mp4"></video></main></body></html>`;
		const { read, requests } = illustratedPage("on", "https://example.com/video", html);
		const result = await read();
		expect(requests).toEqual(["https://example.com/video", "https://example.com/poster.png"]);
		expect(result.media?.[0]).toMatchObject({ mimeType: "image/png" });
		expectPrimaryMediaOmission(result, "video_not_returned", { discovered: 1, returned: 1 });
	});

	it("续读文本不重复请求主图，也不把主动省略主图标记为 partial", async () => {
		const html = `<main><h1>Illustrated article</h1><p>${"Article body with a primary illustration. ".repeat(40)}</p><img src="/diagram.png" alt="Technical diagram" width="800" height="600"></main>`;
		const { read, requests } = illustratedPage("on", "https://example.com/illustrated", html);
		const first = await read();
		expect(first.details).toMatchObject({ completeness: "complete", media: { discovered: 1, returned: 1 } });
		const next = await read({ offset: nextOffset(first) });
		expect(next.details).toMatchObject({ status: "success", snapshot: "hit", completeness: "complete", omissions: [] });
		expect(next.media).toBeUndefined();
		expect(next.content).not.toContain("partial=");
		expect(requests).toEqual(["https://example.com/illustrated", "https://example.com/diagram.png"]);
	});

	it("音频页只记录媒体存在，不请求音频流", async () => {
		const html = `
			<html><head><meta property="og:type" content="audio.other"></head>
			<body><main><h1>Audio lesson</h1><audio src="/lesson.mp3"></audio></main></body></html>`;
		const { read, requests } = page("https://example.com/audio", html, { contentType: "text/html", acceptsImages: true });
		const result = await read();
		expect(requests).toEqual(["https://example.com/audio"]);
		expect(result.media).toBeUndefined();
		expectPrimaryMediaOmission(result, "audio_not_returned", { discovered: 0, returned: 0 });
	});

	it("分段只输出 next，未解析的声明式内容仍报告 partial", async () => {
		const html = `<main><h1>Post</h1><p>${"Visible ".repeat(200)}</p></main><template for="missing"><p>Hidden reply</p></template>`;
		const result = await page(POST, html, { contentType: "text/html" }).read();
		expect(result.details).toMatchObject({
			status: "success", completeness: "partial",
			deferred_fragments: { discovered: 1, resolved: 0, limited: false },
		});
		expect(success(result).omissions).toContainEqual({ kind: "deferred_content", reason: "unresolved_declaration" });
		expect(result.content).not.toContain("Hidden reply");
		expect(result.content).toContain('partial="unresolved_declaration"');
		expect(result.content).toContain('next="');
	});

	it.each([
		{
			name: "文章正文无已知遗漏时报告静态范围内 complete，普通脚本不导致 partial",
			path: "article",
			html: `<html><head><meta property="og:type" content="article"></head><body>
				<article><h1>Static article</h1><p>Complete article body with enough stable content for selection.</p></article>
				<script src="/ordinary-enhancement.js"></script>
			</body></html>`,
			expected: { scope: "static_response", page_kind: "article", text_source: "semantic", completeness: "complete", omissions: [] },
		},
		{
			name: "文章 iframe 进入完整性契约",
			path: "embedded",
			html: `<html><head><meta property="og:type" content="article"></head><body>
				<article><h1>Embedded article</h1><p>Static article content remains available.</p>
					<iframe src="https://player.example/video"></iframe>
				</article>
			</body></html>`,
			expected: { page_kind: "article", completeness: "partial", omissions: [{ kind: "embedded_content", reason: "iframe_not_fetched" }] },
		},
		{
			name: "客户端空壳报告元数据来源和交互内容遗漏",
			path: "app",
			html: `<html><head><title>Client shell</title><meta name="description" content="Only metadata is available."></head>
			<body><div id="app"></div><script src="/app.js"></script></body></html>`,
			expected: { page_kind: "generic", text_source: "metadata", completeness: "partial", omissions: [{ kind: "interactive_content", reason: "client_rendered" }] },
		},
	])("$name", async ({ path, html, expected }) => {
		const result = await page(`https://example.com/${path}`, html, { contentType: "text/html" }).read();
		expect(result.details).toMatchObject({ status: "success", ...expected });
	});

	it("分页保留页面类型和静态 omission", async () => {
		const html = `
			<html><head><meta property="og:type" content="video.other"></head><body>
				<main><h1>Long video page</h1><p>${"Static transcript paragraph. ".repeat(100)}</p>
					<iframe src="https://player.example/embed"></iframe>
				</main>
			</body></html>`;
		const { read } = page("https://example.com/video", html, { contentType: "text/html" });
		const first = await read();
		const second = await read({ offset: nextOffset(first) });
		expect(second.details).toMatchObject({
			status: "success", snapshot: "hit", scope: "static_response", page_kind: "video",
			text_source: success(first).text_source, completeness: "partial",
		});
		expect(success(second).omissions).toEqual(expect.arrayContaining([
			{ kind: "embedded_content", reason: "iframe_not_fetched" },
			{ kind: "primary_media", reason: "video_not_returned" },
		]));
	});
});
