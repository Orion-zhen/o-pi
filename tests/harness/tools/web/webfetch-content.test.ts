import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { expectFailure, fetchPage, success } from "./fetch-fixture.ts";

function readHtml(path: string, html: string, contentType = "text/html") {
	return fetchPage(`https://example.com/${path}`, html, { contentType }).read();
}

function linkList(length: number, path: string, title: string) {
	return Array.from({ length }, (_, i) => `<li><a href="/${path}/${i}">${title} ${i}</a></li>`).join("");
}

function occurrences(value: string, needle: string): number {
	return value.split(needle).length - 1;
}

function expectText(value: string, expected: { includes?: readonly string[]; excludes?: readonly string[] }): void {
	for (const item of expected.includes ?? []) expect(value).toContain(item);
	for (const item of expected.excludes ?? []) expect(value).not.toContain(item);
}

function fixture(name: string) {
	return readFile(new URL(`./fixtures/webfetch/${name}`, import.meta.url), "utf8");
}

describe("webfetch content conversion", () => {
	it("文章转 Markdown 时使用脚本更新后的标题，清理导航并补全链接", async () => {
		const result = await readHtml("docs/page", `
			<html><body><nav>Navigation</nav><article><h1>Draft</h1><p>See <a href="/guide">guide</a>.</p></article>
			<script>document.querySelector('h1').textContent = 'Published article'</script></body></html>`, "text/html; charset=utf-8");
		expect(success(result)).toMatchObject({ scope: "rendered", format: "markdown", title: "Published article", charset: "utf-8" });
		expectText(result.content, { includes: ["# Published article", "https://example.com/guide"], excludes: ["Draft", "Navigation"] });
	});

	it("用作者结构过滤头像链接，不依赖图片 URL 或 alt 关键词", async () => {
		const result = await readHtml("thread", `
			<html><body><article>
				<h1>Discussion</h1>
				<section>
					<a href="/user/alice"><img src="/assets/opaque-a.png" alt="Alice"></a>
					<a href="/user/alice">Alice</a>
					<a href="/user/dave"><img src="/assets/opaque-d.png" alt="Dave"></a>
					<a href="/user/dave">Dave</a>
					<a href="/user/unknown"><img src="/assets/unknown.png"></a>
					<p>${"Alice wrote a useful technical comment. ".repeat(12)}</p>
				</section>
				<section itemprop="author" itemscope itemtype="https://schema.org/Person">
					<a itemprop="url" href="/people/bob"><img itemprop="image" src="/assets/opaque-b.png" alt="Bob"></a>
					<a itemprop="url" href="/people/bob"><span itemprop="name">Bob</span></a>
					<p>${"Bob added independent supporting details. ".repeat(12)}</p>
				</section>
				<img class="member-avatar" src="/assets/opaque-c.png" alt="Member photo">
				<a href="/guides/avatar-parsing">
					<img class="avatar-art" src="/images/avatar-parsing.png" width="640" height="360" alt="Avatar parsing diagram">
				</a>
				<a href="/guides/avatar-parsing">Avatar parsing guide</a>
			</article></body></html>`);
		expectText(result.content, {
			includes: ["[Alice](https://example.com/user/alice)", "[Bob](https://example.com/people/bob)",
				"[Dave](https://example.com/user/dave)", "https://example.com/assets/unknown.png"],
			excludes: ["opaque-a.png", "opaque-b.png", "opaque-c.png", "opaque-d.png"],
		});
		expect(occurrences(result.content, "https://example.com/user/alice")).toBe(1);
		expect(occurrences(result.content, "https://example.com/people/bob")).toBe(1);
		expect(result.content).toContain("https://example.com/images/avatar-parsing.png");
	});

	it("对延迟正文应用同一头像过滤链", async () => {
		const result = await readHtml("thread", `
			<html><body>
				<main><h1>Deferred discussion</h1><div id="comments">Loading</div></main>
				<template for="comments">
					<section>
						<a href="/u/carol"><img src="/assets/carol-photo.png" style="width: 40px; height: 40px" alt="Carol"></a>
						<a href="/u/carol">Carol</a>
						<p>Deferred comment body remains visible.</p>
					</section>
				</template>
			</body></html>`);
		expectText(result.content, {
			includes: ["Deferred comment body remains visible.", "[Carol](https://example.com/u/carol)"],
			excludes: ["carol-photo.png"],
		});
		expect(occurrences(result.content, "https://example.com/u/carol")).toBe(1);
	});

	it.each([
		["source", "<h1>A</h1>", "text/html; charset=utf-8", "source"],
		["readable", '{"value":1}', "application/json", "json"],
		["readable", "<root/>", "application/xml", "xml"],
		["readable", "plain body", "text/plain", "text"],
	] as const)("%s 模式保留 %s 原文", async (mode, body, contentType, format) => {
		const result = await fetchPage("https://example.com/content", body, { contentType }).read({ mode });
		expect(success(result).format).toBe(format);
		expect(result.content).toContain(body);
	});

	it.each([
		["text/plain", { title: "Title" }, { includes: ["# Title"], excludes: ["<article>", "nav"] }],
		["application/octet-stream", {}, { includes: ["Body"], excludes: ["<html>"] }],
	] as const)(".html URL 在 readable 模式下即使响应头误报 %s 也抽取正文", async (contentType, metadata, text) => {
		const html = "<html><head><title>Doc</title></head><body><nav>nav</nav><article><h1>Title</h1><p>Body</p></article></body></html>";
		const result = await readHtml("docs/page.html", html, contentType);
		expect(success(result)).toMatchObject({ format: "markdown", content_type: contentType, ...metadata });
		expectText(result.content, text);
	});

	it.each([
		["含 NUL 的二进制响应", Buffer.from([65, 0, 66]), "text/plain"],
		["非法 Content-Type header", Buffer.from("x"), "bad header"],
	] as const)("拒绝%s", async (_, body, contentType) => {
		expectFailure(await fetchPage("https://example.com/a.txt", body, { contentType }).read(), "UNSUPPORTED_CONTENT_TYPE");
	});

	it.each([
		{
			name: "长侧栏与不可阅读的短媒体正文竞争",
			head: "<head><title>Generic site title</title></head>",
			outside: `<aside><h2>Community rules</h2><ul>${"<li>Long sidebar rule</li>".repeat(80)}</ul></aside>`,
			includes: ["# Primary media post", "https://example.com/media.jpg"], excludes: ["Long sidebar rule"],
		},
		{
			name: "Readability 选中与唯一主标题无关的区域",
			head: "",
			outside: `<section><p>${"Competing prose outside the semantic main. ".repeat(30)}</p></section>`,
			includes: ["# Primary media post"], excludes: ["Competing prose"],
		},
	])("$name 时回退到 main", async ({ head, outside, includes, excludes }) => {
		const result = await readHtml("post", `
			<html>${head}<body>
				<main><h1>Primary media post</h1><img src="/media.jpg" alt="Primary media"></main>
				${outside}
			</body></html>`);
		expect(success(result)).toMatchObject({ format: "markdown", title: "Primary media post" });
		expectText(result.content, { includes, excludes });
	});

	it("延迟长文被 Readability 选为正文时仍合并原始主内容", async () => {
		const result = await readHtml("post", `
			<html><body>
				<main>
					<h1>Original media post</h1>
					<img src="/post.jpg" alt="Detailed original post image">
					<div id="replies">Loading replies</div>
				</main>
				<template for="replies">
					<section><h2>Replies</h2><p>${"Long deferred discussion. ".repeat(80)}</p></section>
				</template>
			</body></html>`);
		expect(success(result).title).toBe("Original media post");
		expectText(result.content, { includes: ["# Original media post", "Long deferred discussion"], excludes: ["Loading replies"] });
	});

	it("基础帖子与 template[for] 评论分区保留，并清理通用交互控件", async () => {
		const result = await readHtml("discussion", await fixture("deferred-template.html"));
		expectText(result.content, {
			includes: ["# Image discussion", "Original post summary.", "Legitimate similarly named content.", "https://example.com/post.jpg", "## Deferred content", "First useful deferred comment."],
			excludes: ["Loading comments", "Join the conversation", "Newest", "Unmatched ordinary template content.", "Unsafe composer"],
		});
	});

	it("展开声明式 Shadow DOM，包括受深度限制的嵌套内容", async () => {
		const result = await readHtml("components", await fixture("declarative-shadow-dom.html"));
		expectText(result.content, { includes: ["Stable light DOM introduction.", "## Deferred content", "Visible declarative shadow content.", "Nested declarative shadow detail."] });
	});

	it("提取 body noscript fallback，并过滤危险节点与跟踪像素", async () => {
		const result = await readHtml("fallback", await fixture("noscript-fallback.html"));
		expectText(result.content, {
			includes: ["# Static fallback", "Useful fallback article body.", "https://example.com/diagram.png"],
			excludes: ["tracking.gif", "bad()", "Unsafe form", "frame.example"],
		});
	});

	it("限制声明片段数量且不会重复或崩溃", async () => {
		const manyShadows = Array.from(
			{ length: 70 },
			(_, index) => `<x-fragment><template shadowrootmode="open"><p>Fragment ${index}</p></template></x-fragment>`,
		).join("");
		const result = await readHtml("limits", `<html><body><main><h1>Limits</h1></main>${manyShadows}</body></html>`);
		expect(result.content).toContain("Fragment 0");
		expect(result.content).not.toContain("Fragment 69");
		expect(success(result).deferred_fragments.limited).toBe(true);
	});

	it("超过声明式嵌套深度时删除更深内容并标记上限", async () => {
		const nested = `${'<x-depth><template shadowrootmode="open">'.repeat(10)}
			<p>Too deeply nested</p>
			${"</template></x-depth>".repeat(10)}`;
		const result = await readHtml("depth", `<html><body><main><h1>Depth limit</h1></main>${nested}</body></html>`);
		expect(result.content).not.toContain("Too deeply nested");
		expect(success(result).deferred_fragments.limited).toBe(true);
	});

	it("普通页面只有 logo 或头像时不选择主图", async () => {
		const { read, requests } = fetchPage("https://example.com/about", `
			<html><body><main>
				<h1>Organization profile</h1>
				<p>${"Organization reference text. ".repeat(20)}</p>
				<img class="site-logo" src="/logo.png" width="400" height="100" alt="Organization logo">
				<img class="profile-avatar" src="/avatar.jpg" width="192" height="192" alt="User avatar">
			</main></body></html>`, { contentType: "text/html", mediaMode: "on" });
		expect(success(await read()).media.discovered).toBe(0);
		expect(requests).toHaveLength(1);
	});

	it("解析 JSON-LD 对象、数组和 @graph，只提取已知字段", async () => {
		const result = await readHtml("watch/42", `
			<html><head>
				<title>Fallback title</title>
				<script type="application/ld+json">
					[
						{"@type":"WebSite","name":"Ignored site shell"},
						{"@graph":[
							{
								"@type":"VideoObject",
								"name":"Structured video",
								"description":"Structured description",
								"author":[{"@type":"Person","name":"Alice"},"Studio"],
								"datePublished":"2026-07-20",
								"thumbnailUrl":["/thumb.jpg",{"@type":"ImageObject","url":"/thumb-2.jpg","width":640,"height":360}],
								"contentUrl":"/video.mp4",
								"embedUrl":"https://player.example.com/embed/42",
								"transcript":"Structured transcript"
							}
						]}
					]
				</script>
			</head><body></body></html>`);
		expect(success(result).title).toBe("Structured video");
		expectText(result.content, { includes: ["# Structured video", "Structured description"] });
	});

	it("无效或超限 JSON-LD 产生通用遗漏，SPA 空壳回退到标准元数据", async () => {
		const oversized = JSON.stringify({ "@type": "Article", articleBody: "x".repeat(300_000) });
		const result = await readHtml("app", `
			<html><head>
				<title>Shell title</title>
				<meta name="description" content="Shell description">
				<meta property="og:title" content="Shell Open Graph title">
				<script type="application/ld+json">{"broken":</script>
				<script type="application/ld+json">${oversized}</script>
			</head><body><div id="app"></div><script src="https://cdn.example.com/app.js"></script></body></html>`);
		expect(success(result)).toMatchObject({ title: "Shell Open Graph title", format: "markdown" });
		expectText(result.content, { includes: ["# Shell Open Graph title", "Shell description"] });
		expect(success(result).omissions).toContainEqual({ kind: "structured_data", reason: "invalid_or_limited" });
	});

	it("大型商品列表的结构化数据超限时保留正文并标记遗漏", async () => {
		const items = Array.from({ length: 520 }, (_, i) => ({ "@type": "Product", name: `Book ${i}` }));
		const result = await readHtml("catalog", `<html><head><script type="application/ld+json">${JSON.stringify(items)}</script></head>
			<body><main><h1>Catalog</h1><p>Available books</p></main></body></html>`);
		expect(result.content).toContain("Available books");
		expect(success(result).omissions).toContainEqual({ kind: "structured_data", reason: "invalid_or_limited" });
	});

	it("标题优先级为正文标题、标准元数据标题、document title", async () => {
		const withHeading = await readHtml("article", `
				<head>
					<title>Document</title>
					<meta property="og:title" content="Open Graph">
					<script type="application/ld+json">
						{
							"@type":"https://schema.org/Article",
							"headline":"Structured",
							"image":{"@type":"ImageObject","name":"Nested cover","url":"/cover.jpg"}
						}
					</script>
				</head>
				<body><article>
					<h1>Article heading</h1>
					<img src="/illustration.jpg" alt="Detailed article illustration">
					<p>${"Body ".repeat(120)}</p>
				</article></body>
			`);
		expect(success(withHeading)).toMatchObject({ title: "Article heading", page_kind: "article", text_source: "readability" });

		const metadataOnly = await readHtml("shell", `
				<head>
					<title>Document</title>
					<meta property="og:title" content="Open Graph">
					<script type="application/ld+json">{"@type":"Article","headline":"Structured"}</script>
				</head><body></body>
			`);
		expect(success(metadataOnly)).toMatchObject({ title: "Open Graph", text_source: "metadata" });
	});

	it.each([
		["semantic", "<main><h1>Semantic source</h1><p>Short stable semantic body.</p></main>", "semantic"],
		["body fallback after unique h1 signal", '<div><h1>Heading source</h1><img src="/cover.jpg" alt="Detailed cover"></div>', "body"],
		["body", "<body><p>Short body fallback without a semantic container.</p></body>", "body"],
	] as const)("记录 %s 正文来源", async (_, html, expected) => {
		const result = await readHtml("source", html);
		expect(success(result).text_source).toBe(expected);
	});

	it("媒体页拒绝导航推荐正文，返回标题、描述和作者元数据", async () => {
		const recommendations = linkList(60, "recommended", "Recommended video");
		const result = await readHtml("video/42", `
			<html><head>
				<title>Generic video portal</title>
				<meta property="og:type" content="video.other">
				<meta property="og:title" content="How the renderer works">
				<meta property="og:description" content="A focused explanation of the rendering pipeline.">
				<meta property="og:image" content="/cover.jpg">
				<script type="application/ld+json">
					{"@type":"VideoObject","name":"How the renderer works","author":{"name":"Alice"},"datePublished":"2026-07-22"}
				</script>
			</head><body>
				<header><a href="/">Home</a><a href="/popular">Popular</a></header>
				<div class="video-info"><h1>How the renderer works</h1><span>12K views</span></div>
				<section class="recommendations"><h2>Recommended</h2><ul>${recommendations}</ul></section>
			</body></html>`);
		expect(success(result)).toMatchObject({ title: "How the renderer works", page_kind: "video" });
		expectText(result.content, {
			includes: ["# How the renderer works", "A focused explanation of the rendering pipeline.", "**Author:** Alice", "**Published:** 2026-07-22"],
			excludes: ["Recommended video"],
		});
	});

	it("按语义候选质量选择 itemprop articleBody，不混入链接列表", async () => {
		const result = await readHtml("article", `
			<html><body>
				<section class="toolbar"><a href="/one">One</a><a href="/two">Two</a></section>
				<div itemprop="articleBody">
					<h1>Semantic article</h1>
					<p>${"Substantive paragraph with evidence. ".repeat(30)}</p>
				</div>
				<aside><ul>${'<li><a href="/related">Related item</a></li>'.repeat(80)}</ul></aside>
			</body></html>`);
		expectText(result.content, { includes: ["Substantive paragraph with evidence."], excludes: ["Related item", "[One]"] });
	});

	it("无合格 DOM 候选时先使用 JSON-LD articleBody 和 transcript，再放弃 body 链接农场", async () => {
		const links = linkList(80, "item", "Trending item");
		const result = await readHtml("report", `
			<html><head>
				<script type="application/ld+json">
					{
						"@type":"Article",
						"headline":"Structured report",
						"description":"Structured report summary.",
						"articleBody":"The structured article body contains the verified findings.",
						"transcript":"The structured transcript contains supporting remarks."
					}
				</script>
			</head><body><div class="trending"><ul>${links}</ul></div></body></html>`);
		expectText(result.content, {
			includes: ["# Structured report", "The structured article body contains the verified findings.", "The structured transcript contains supporting remarks."],
			excludes: ["Trending item", "Structured report summary."],
		});
	});

	it("section 仅按规范化相等和包含关系去重 description 与 transcript", async () => {
		const repeated = "A stable description already present in the article body.";
		const result = await readHtml("deduplicated", `
			<html><head>
				<meta name="description" content="${repeated}">
				<script type="application/ld+json">
					{"@type":"Article","headline":"Deduplicated article","description":"${repeated}","transcript":"${repeated}"}
				</script>
			</head><body><article><h1>Deduplicated article</h1><p>${repeated}</p></article></body></html>`);
		expect(occurrences(result.content, repeated)).toBe(1);
	});

	it("已有短段落正文时 metadata description 不补写到正文", async () => {
		const result = await readHtml("short", `
			<html><head><meta name="description" content="Metadata summary must remain supplemental."></head>
			<body><article><h1>Short article</h1><p>Brief but complete body.</p></article></body></html>`);
		expectText(result.content, { includes: ["Brief but complete body."], excludes: ["Metadata summary must remain supplemental."] });
	});

	it("选中正文继续保留 GFM 表格、代码块和绝对链接", async () => {
		const result = await readHtml("reference", `
			<html><body><article>
				<h1>Technical reference</h1>
				<p>${"Technical introduction. ".repeat(30)}</p>
				<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>mode</td><td>safe</td></tr></tbody></table>
				<pre><code class="language-ts">const mode = "safe";</code></pre>
				<p>Read the <a href="/guide">complete guide</a>.</p>
			</article><aside>${"Unrelated sidebar. ".repeat(100)}</aside></body></html>`);
		expectText(result.content, {
			includes: ["| Name | Value |", "```", 'const mode = "safe";', "[complete guide](https://example.com/guide)"],
			excludes: ["Unrelated sidebar"],
		});
	});

	it("没有 Readability、语义根、主标题或结构化正文时使用 body fallback", async () => {
		const result = await readHtml("plain", `<html><body><div>${"Plain fallback body text. ".repeat(20)}</div></body></html>`);
		expect(result.content).toContain("Plain fallback body text.");
	});
});
