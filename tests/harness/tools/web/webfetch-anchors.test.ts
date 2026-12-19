import { describe, expect, it } from "vitest";

import { httpResponse, redirectResponse } from "../../../helpers/http.ts";
import { expectFailure, fetchPage, nextOffset, type PageSource } from "./fetch-fixture.ts";

const DOCS = "https://example.com/docs";
const HTML = `<html><head><title>Entire guide</title>
	<meta property="og:image" content="https://example.com/unrelated.png">
	<script type="application/ld+json">{"@type":"Article","articleBody":"Unrelated structured article body."}</script>
	</head><body><main><h1>Entire guide</h1><p>Introduction outside the selection.</p>
	<div><h2 id="authentication">Authentication</h2><p>${"Use a scoped access token. ".repeat(100)}</p></div>
	<div><h3 id="refresh">Refresh</h3><p>Renew the access token before expiry.</p>
	<pre><code>const token = await refresh();</code></pre></div>
	<div><h2 id="errors">Errors</h2><p>Unrelated error reference.</p><iframe src="/player"></iframe></div>
	</main></body></html>`;

function docs(source: PageSource = HTML, url = DOCS, contentType = "text/html") {
	return fetchPage(url, source, { contentType, acceptsImages: false });
}

describe("webfetch 原生锚点", () => {
	it("跨容器读取标题及其子章节，选区外元数据和遗漏不混入结果", async () => {
		const { read, requests } = docs(async (_url, init) => {
			expect(init.headers.Accept).toMatch(/^text\/html/);
			return httpResponse(200, HTML, { "content-type": "text/html" });
		});
		const result = await read({ url: `${DOCS}#authentication` });
		expect(requests).toEqual(["https://example.com/docs"]);
		expect(result.details).toMatchObject({ status: "success", anchor: "authentication", completeness: "complete", omissions: [], title: "Authentication" });
		for (const text of ["Authentication", "Use a scoped access token", "Refresh", "const token = await refresh();"]) expect(result.content).toContain(text);
		for (const text of ["Entire guide", "Introduction outside", "Unrelated", "unrelated.png", "partial="]) expect(result.content).not.toContain(text);
		expect(result.content).toContain('anchor="authentication"');
	});

	it("正文包含章节标题词时，不把整段正文当成标题重复内容删除", async () => {
		const html = '<html><body><main><h2 id="auth">Authentication</h2><p>Authentication requires a scoped token and an explicit expiry.</p><h2>Next</h2></main></body></html>';
		const result = await docs(html, `${DOCS}#auth`).read();
		expect(result.content).toContain("Authentication requires a scoped token and an explicit expiry.");
		expect(result.content).not.toContain("Next");
	});

	it("不同锚点和整页使用独立 snapshot，分页偏移相对所选章节", async () => {
		const { read, webfetch, requests } = docs();
		webfetch.limits.default_output_chars = 1000;
		const whole = await read();
		const first = await read({ url: `${DOCS}#authentication` });
		const other = await read({ url: `${DOCS}#errors` });
		webfetch.limits.default_output_chars = 20000;
		const next = await read({ url: `${DOCS}#authentication`, offset: nextOffset(first) });
		expect(whole.content).toContain("Entire guide");
		expect(other.content).not.toContain("Authentication");
		expect(next.details).toMatchObject({ status: "success", snapshot: "hit", anchor: "authentication", completeness: "complete" });
		expect(next.content).toContain("Renew the access token");
		expect(next.content).not.toContain("Unrelated error reference");
		expect(next.content).not.toContain("partial=");
		expect(requests).toHaveLength(3);
	});

	it.each([
		['<h2 id="配置">Settings</h2><p>Selected body.</p><h2>Next</h2><p>Outside body.</p>', "%E9%85%8D%E7%BD%AE"],
		['<h2><a id="named"></a>Settings</h2><p>Selected body.</p><h2>Next</h2><p>Outside body.</p>', "named"],
		['<a name="named"></a><h2>Settings</h2><p>Selected body.</p><h2>Next</h2><p>Outside body.</p>', "named"],
		['<section id="section"><h2>Settings</h2><p>Selected body.</p></section><p>Outside body.</p>', "section"],
		['<p id="note">Selected body.</p><p>Outside body.</p>', "note"],
	])("按真实目标读取 Unicode、标题内锚点、命名锚点和容器：%s", async (body, hash) => {
		const result = await docs(`<main>${body}</main>`, `${DOCS}#${hash}`).read();
		expect(result.details.status).toBe("success");
		expect(result.content).toContain("Selected body.");
		expect(result.content).not.toContain("Outside body.");
	});

	it.each(["missing", "/route", "settings", "hidden", "in-template", "%E0%A4"])("不存在或非静态目标不回退到整页：%s", async (hash) => {
		const html = '<main><h2>Settings</h2><p>Do not return the whole page.</p><div hidden id="hidden">Hidden</div><template><h2 id="in-template">Later</h2></template></main>';
		const result = await docs(html, `${DOCS}#${hash}`).read();
		expectFailure(result, "ANCHOR_NOT_FOUND");
		expect(result.content).not.toContain("Do not return the whole page");
	});

	it.each([
		["/final", "authentication"],
		["/final#errors", "errors"],
		["/final#", undefined],
	])("重定向继承、替换或清空 fragment：%s", async (location, anchor) => {
		const { read, requests } = docs(async () => requests.length === 1
			? redirectResponse(location)
			: httpResponse(200, HTML, { "content-type": "text/html" }), "https://example.com/start#authentication");
		const result = await read();
		expect(requests).toEqual(["https://example.com/start", "https://example.com/final"]);
		expect(result.details).toMatchObject({
			status: "success", requested_url: "https://example.com/start", final_url: "https://example.com/final", redirect_count: 1,
		});
		if (anchor === undefined) {
			expect(result.details).not.toHaveProperty("anchor");
			expect(result.content).toContain("Entire guide");
		} else expect(result.details).toHaveProperty("anchor", anchor);
	});

	it("正文链接保留 fragment，source 模式仍返回整份源码", async () => {
		const html = '<html><body><main><h1>Guide</h1><p>This guide describes how to configure credentials, renew access tokens, and diagnose request failures. Read the <a href="/docs#authentication">authentication section</a> and <a href="#errors">errors</a>.</p></main></body></html>';
		const { read, requests } = docs(html);
		const readable = await read();
		expect(readable.content).toContain("https://example.com/docs#authentication");
		expect(readable.content).toContain("https://example.com/docs#errors");
		const source = await read({ url: `${DOCS}#missing`, mode: "source" });
		expect(source.content).toContain(html);
		expect(source.details).not.toHaveProperty("anchor");
		const found = await read({ url: `${DOCS}#errors`, mode: "source", find: "credentials" });
		expect(found.details).toMatchObject({ snapshot: "hit", range: { matches: 1 } });
		expect(requests).toEqual([DOCS, DOCS]);
	});

	it("保留选区内的真实遗漏，不把选区外 iframe 带入结果", async () => {
		const { webfetch, read } = docs(HTML.replace("Unrelated error reference.", "Unrelated error reference. ".repeat(100)));
		webfetch.limits.default_output_chars = 1000;
		const result = await read({ url: `${DOCS}#errors` });
		expect(result.details).toMatchObject({ status: "success", completeness: "partial", omissions: [{ kind: "embedded_content", reason: "iframe_not_fetched" }] });
		expect(result.content).toContain('partial="iframe_not_fetched"');
		expect(result.content).toContain('next="');
	});

	it("声明位于选区外时，仍解析明确指向选区内目标的延迟正文", async () => {
		const html = '<html><body><main><h2 id="comments">Comments</h2><div id="reply">Loading</div><h2>Next</h2><p>Outside body.</p></main><template for="reply"><p>Resolved selected reply.</p></template></body></html>';
		const result = await docs(html, `${DOCS}#comments`).read();
		expect(result.content).toContain("Resolved selected reply.");
		expect(result.content).not.toContain("Outside body.");
		expect(result.details).toMatchObject({ status: "success", deferred_fragments: { discovered: 1, resolved: 1 }, completeness: "complete" });
	});

	it("非 HTML 响应不假装完成锚点选读", async () => {
		const { read } = docs("# Authentication\nMarkdown without native IDs.", `${DOCS}#authentication`, "text/markdown");
		expectFailure(await read(), "ANCHOR_NOT_FOUND");
	});
});
