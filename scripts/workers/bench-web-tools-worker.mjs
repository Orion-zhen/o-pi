import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { loadTypeScript } from "../benchmark/loader.mjs";

const mode = process.argv[2] ?? "search";
if (mode === "html") {
	await runHtmlBenchmark(process.argv[3] ?? "article");
} else if (mode === "search" || mode === "fetch" || mode === "fetch-image-skip") {
	await runToolBenchmark(mode);
} else {
	throw new Error("mode must be search, fetch, fetch-image-skip, or html");
}

async function runToolBenchmark(toolMode) {
	process.env.PI_CODING_AGENT_DIR = "/__o_pi_missing_benchmark_agent__";
	process.env.BRAVE_SEARCH_API_KEY = "benchmark-key";
	delete process.env.EXA_API_KEY;
	delete process.env.TAVILY_API_KEY;
	const tools = new Map();
	let close;
	let imageReads = 0;
	const undici = createRequire(import.meta.url)("undici/index.js");
	const originalFetch = undici.fetch;
	undici.fetch = async () => toolMode === "fetch-image-skip"
		? skippedImageResponse(() => { imageReads += 1; })
		: toolMode === "search"
			? response(JSON.stringify({ grounding: { generic: [{ title: "Pi docs", url: "https://example.com/", snippets: ["Pi coding agent documentation and reference."] }] } }), "application/json")
			: response("hello benchmark");
	try {
		const { hostSite } = await loadTypeScript("src/harness/workspace/site.ts");
		const started = performance.now();
		const { createWebTools } = await loadTypeScript("src/harness/tools/web/register.ts");
		const { workspaceRegistrar } = await loadTypeScript("src/harness/tools/register.ts");
		const register = workspaceRegistrar(tool => tools.set(tool.name, tool), { registerTool() {}, prepared() {} });
		close = createWebTools(register, hostSite.saveTempFile);
		const registered = performance.now();
		const tool = tools.get(toolMode === "search" ? "websearch" : "webfetch");
		if (tool === undefined) throw new Error(`${toolMode} was not registered`);
		const params = toolMode === "search"
			? { query: "pi", limit: 1 }
			: toolMode === "fetch-image-skip"
				? { url: "https://example.com/direct.png" }
				: { url: "https://example.com/", mode: "source" };
		const context = {
			sessionManager: { getSessionId: () => "benchmark" },
			model: { input: toolMode === "fetch-image-skip" ? ["text", "image"] : ["text"] },
		};
		const first = await tool.execute(`${toolMode}-cold`, params, undefined, undefined, context);
		const firstCompleted = performance.now();
		const warm = await tool.execute(`${toolMode}-warm`, params, undefined, undefined, context);
		const warmCompleted = performance.now();
		if (first.details.status !== "success" || warm.details.status !== "success") throw new Error(`${toolMode} benchmark failed: ${JSON.stringify([first.details, warm.details])}`);
		if (toolMode === "fetch-image-skip" && imageReads !== 0) throw new Error("unsupported image output read response bytes");
		console.log(JSON.stringify({
			registrationMs: registered - started,
			firstToolMs: firstCompleted - registered,
			warmToolMs: warmCompleted - firstCompleted,
			...(toolMode === "fetch-image-skip" ? { imageReads } : {}),
		}));
	} finally {
		try {
			await close?.();
		} finally {
			undici.fetch = originalFetch;
		}
	}
}

async function runHtmlBenchmark(scenario) {
	const html = htmlFixture(scenario);
	const started = performance.now();
	const { parseHTML } = await import("linkedom");
	const { htmlToMarkdown } = await loadTypeScript("src/harness/tools/web/content/html-content-converter.ts");
	const imported = performance.now();
	const result = htmlToMarkdown({ document: parseHTML(html).document, scripts: "none" }, {
		finalUrl: "https://example.com/page", mime: "text/html", charset: "utf-8", charThreshold: 500, mediaEnabled: true,
	});
	const completed = performance.now();
	if ("status" in result || result.text.length === 0) throw new Error(`HTML benchmark ${scenario} did not produce content`);
	console.log(JSON.stringify({
		importMs: imported - started,
		conversionMs: completed - imported,
		maxRssMb: process.resourceUsage().maxRSS / 1024,
		inputMb: Buffer.byteLength(html) / 1024 / 1024,
	}));
}

function htmlFixture(scenario) {
	if (scenario === "deferred") {
		const commentBody = "Bounded deferred discussion with stable technical evidence, context, links, and quoted source material. ".repeat(4);
		const comments = Array.from({ length: 10_000 }, (_, index) => `<section><h2>Comment ${index}</h2><p>${commentBody}</p></section>`).join("");
		return `<html><head><meta property="og:title" content="Large discussion"><meta property="og:image" content="/post.jpg"></head><body><main><h1>Large discussion</h1><p>Original static post.</p><div id="comments">Loading</div></main><template for="comments">${comments}</template></body></html>`;
	}
	if (scenario === "video") {
		const recommendations = Array.from({ length: 8_000 }, (_, index) => `<li><a href="/watch/${index}">Recommended media item ${index}</a></li>`).join("");
		return `<html><head><meta property="og:type" content="video.other"><meta property="og:title" content="Static video metadata"><meta property="og:description" content="A focused static description."><meta property="og:image" content="/cover.jpg"></head><body><header><a href="/">Home</a></header><div class="video-info"><h1>Static video metadata</h1><span>Author</span></div><section class="recommendations"><ul>${recommendations}</ul></section></body></html>`;
	}
	if (scenario === "article") {
		const paragraphBody = "contains stable article prose, a concrete fact, and enough context for extraction. ".repeat(3);
		const paragraphs = Array.from({ length: 8_000 }, (_, index) => `<p>Paragraph ${index} ${paragraphBody}</p>`).join("");
		return `<html><head><title>Large article</title></head><body><nav>Navigation</nav><article><h1>Large article</h1>${paragraphs}</article><aside>Related links</aside></body></html>`;
	}
	if (scenario === "hostile") {
		const templates = Array.from({ length: 4_000 }, (_, index) => `<template for="missing-${index}"><p>Ignored fragment ${index}</p></template>`).join("");
		const invalidJsonLd = Array.from({ length: 80 }, (_, index) => `<script type="application/ld+json">{"broken":${index},</script>`).join("");
		const wideJsonLd = JSON.stringify(Array.from({ length: 60_000 }, () => null));
		return `<html><head>${invalidJsonLd}<script type="application/ld+json">${wideJsonLd}</script></head><body><main><h1>Hostile metadata</h1><p>Visible content survives bounded analysis.</p></main>${templates}</body></html>`;
	}
	throw new Error(`unknown HTML benchmark scenario: ${scenario}`);
}

function skippedImageResponse(onRead) {
	return {
		status: 200,
		statusText: "OK",
		headers: new Headers({ "content-type": "image/png", "content-length": String(4 * 1024 * 1024) }),
		body: {
			getReader() {
				return {
					async read() {
						onRead();
						return { done: false, value: Buffer.alloc(4 * 1024 * 1024) };
					},
					async cancel() {},
				};
			},
			async cancel() {},
		},
	};
}

function response(body, contentType = "text/plain; charset=utf-8") {
	const bytes = Buffer.from(body);
	return {
		status: 200,
		statusText: "OK",
		headers: new Headers({ "content-type": contentType, "content-length": String(bytes.byteLength) }),
		body: {
			getReader() {
				let sent = false;
				return {
					async read() {
						if (sent) return { done: true };
						sent = true;
						return { done: false, value: bytes };
					},
					async cancel() {},
				};
			},
			async cancel() {},
		},
	};
}
