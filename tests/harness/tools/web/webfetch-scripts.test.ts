import { expect, it } from "vitest";
import { createElement, Suspense, use } from "react";
import { renderToReadableStream } from "react-dom/server";
import { httpResponse, redirectResponse } from "../../../helpers/http.ts";
import { fetchPage, success } from "./fetch-fixture.ts";

const page = "https://example.com/news/post";

it("读取 React 流式正文，续读复用渲染后的快照，源码保留占位符", async () => {
	const article = Promise.withResolvers<string>();
	function Article() {
		return createElement("p", null, use(article.promise));
	}
	const stream = await renderToReadableStream(createElement("html", null, createElement("body", null,
		createElement("main", null, createElement(Suspense, { fallback: "Loading..." }, createElement(Article))))));
	const html = new Response(stream).text();
	article.resolve("这里是延迟到达的完整文章。");
	const { read, requests } = fetchPage(page, await html, { contentType: "text/html" });
	const result = await read();
	expect(success(result).scope).toBe("rendered");
	expect(result.content).toContain("这里是延迟到达的完整文章。");
	expect(result.content).not.toContain("Loading...");
	expect(success(await read({ find: "完整文章" })).snapshot).toBe("hit");
	expect(requests).toEqual([page]);
	expect((await read({ mode: "source" })).content).toContain("Loading...");
});

it("每次渲染使用当前配置的沙箱内存上限", async () => {
	const { read, webfetch } = fetchPage(page, `<html><body><main>内存不足</main><script>
		const data = new ArrayBuffer(24 * 1024 * 1024);
		document.querySelector('main').textContent = '加载完成';
	</script></body></html>`, { contentType: "text/html" });
	expect(webfetch.limits.render_memory_mib).toBe(256);
	expect((await read()).content).toContain("加载完成");
	webfetch.limits.render_memory_mib = 16;
	expect((await read()).content).toContain("内存不足");
});

it("从同源模块加载的文章中读取锚点", async () => {
	const { read } = fetchPage(`${page}#article`, async url => {
		if (url.href === page) return httpResponse(200, `<html><body><main></main><script type="module">
			import { article } from './post.js';
			document.querySelector('main').innerHTML = await article();
		</script></body></html>`, { "content-type": "text/html" });
		if (url.pathname === "/news/post.js") return httpResponse(200,
			`export async function article() { return (await fetch('/article')).text(); }`, { "content-type": "text/javascript" });
		return httpResponse(200, '<article id="article">Streams by Alice</article>', { "content-type": "text/html" });
	});
	const result = await read();
	expect(success(result).anchor).toBe("article");
	expect(result.content).toContain("Streams by Alice");
});

it("应用脚本重定向到 CDN 时不访问跨源地址", async () => {
	const { read, requests } = fetchPage(page, async url => url.href === page
		? httpResponse(200, '<html><body><div id="app"></div><script src="/app.js"></script></body></html>', { "content-type": "text/html" })
		: redirectResponse("https://cdn.example.com/app.js"));
	expect(success(await read()).completeness).toBe("partial");
	expect(requests).toEqual([page, "https://example.com/app.js"]);
});
