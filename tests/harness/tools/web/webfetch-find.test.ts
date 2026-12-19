import { describe, expect, it } from "vitest";

import type { WebFetchResult } from "../../../../src/harness/tools/web/core/types.ts";
import { expectFailure, fetchPage, imageStream, nextOffset, type PageSource, success } from "./fetch-fixture.ts";

function docs(source: PageSource, contentType = "text/plain", url = URL) {
	return fetchPage(url, source, { contentType, mediaMode: "on" });
}

function found(result: WebFetchResult) {
	const { range } = success(result);
	if (range.kind !== "find") throw new Error(`expected find, got ${range.kind}`);
	return range;
}

function assertPassages(result: WebFetchResult, original: string, limit: number) {
	const range = found(result);
	let chars = 0;
	let end = range.start;
	for (const passage of range.passages) {
		expect(passage.start).toBeGreaterThanOrEqual(end);
		expect(passage.end).toBeGreaterThan(passage.start);
		expect(result.content).toContain(`[${passage.start}-${passage.end}]\n${original.slice(passage.start, passage.end)}`);
		chars += passage.end - passage.start;
		end = passage.end;
	}
	expect(chars).toBeLessThanOrEqual(limit);
	expect(result.content).not.toMatch(/[\uD800-\uDFFF]/u);
	return range;
}

const URL = "https://example.com/docs";
const GAP = "Unrelated documentation paragraph. ".repeat(40);
const SECTIONS = Array.from({ length: 5 }, (_, index) => `Occurrence ${index}: AbortSignal controls cancellation.`);
const LONG = SECTIONS.join(`\n\n${GAP}\n\n`);

describe("webfetch find", () => {
	it("直接定位少量多处命中，并用同一 snapshot 继续查找，不返回整页", async () => {
		const { read, webfetch, requests } = docs(LONG);
		webfetch.limits.find_max_passages = 3;
		const first = await read({ find: "abortsignal" });
		const range = assertPassages(first, LONG, 2400);
		expect(range).toMatchObject({ start: 0, matches: 3, has_more: true });
		expect(range.passages).toHaveLength(3);
		expect(range.next_offset).toBe(LONG.indexOf("AbortSignal", LONG.indexOf("Occurrence 3")));
		expect(first.content).toContain('matches="3"');
		expect(first.content).not.toContain(GAP);
		expect(first.content).not.toContain("partial=");
		const second = await read({ find: "abortsignal", offset: nextOffset(first) });
		expect(found(second)).toMatchObject({ matches: 2, has_more: false });
		expect(second.details).toMatchObject({ snapshot: "hit", completeness: "complete" });
		expect(second.content).not.toContain("Occurrence 0");
		expect(requests).toHaveLength(1);
	});

	it("片段数服从本次配置，修改数量后仍复用相同文本 snapshot", async () => {
		const { read, webfetch, requests } = docs(LONG);
		for (const maxPassages of [1, 4]) {
			webfetch.limits.find_max_passages = maxPassages;
			const result = await read({ find: "AbortSignal" });
			const range = found(result);
			expect(range.passages).toHaveLength(maxPassages);
			expect(range.matches).toBe(maxPassages);
		}
		expect(requests).toHaveLength(1);
	});

	it("按字面子串忽略大小写，合并邻近命中，保留原文及 Unicode 坐标", async () => {
		const body = `İ 😀 中文前缀\n\nCall FOO() here, then foo() again. foooooo does not match.\n\n${GAP}`;
		const result = await docs(body).read({ find: "foo()" });
		const range = assertPassages(result, body, 300);
		expect(range).toMatchObject({ matches: 2, has_more: false });
		expect(range.passages).toHaveLength(1);
		expect(result.content).toContain("FOO()");
		expect(result.content).toContain("foo()");
	});

	it("尽量保留短代码块，代码中的空行不切断上下文", async () => {
		const block = '```ts\nconst controller = new AbortController();\n\nawait request({ signal: controller.signal });\n```';
		const body = `${GAP}\n\n${block}\n\n${GAP}`;
		const result = await docs(body, "text/markdown").read({ find: "controller.signal" });
		expect(result.content).toContain(block);
		assertPassages(result, body, 400);
	});

	it("运行时字符预算由所有片段共享，缩减上下文而不切断命中或字符", async () => {
		const body = Array.from({ length: 5 }, () => `${"😀".repeat(500)} token ${"😀".repeat(500)}`).join("\n\n");
		const { read, webfetch } = docs(body);
		webfetch.limits.default_output_chars = 1000;
		const first = await read({ find: "token" });
		const start = assertPassages(first, body, 1000);
		expect(start.has_more).toBe(true);
		const next = await read({ find: "token", offset: nextOffset(first) });
		const end = assertPassages(next, body, 1000);
		expect(end.has_more).toBe(false);
		expect(start.matches + end.matches).toBe(5);
	});

	it("最长辅助平面查找串不因 UTF-16 长度超过配置预算而遗漏", async () => {
		const find = "𝒜".repeat(512);
		const { read, webfetch } = docs(find);
		webfetch.limits.default_output_chars = 1000;
		const result = await read({ find });
		expect(found(result)).toMatchObject({ matches: 1, has_more: false });
		expect(result.content).toContain(find);
	});

	it("没有命中是成功的空结果，offset 之后没有匹配时不回到开头", async () => {
		const { read, requests } = docs("only Token here");
		const empty = await read({ find: "absent" });
		expect(found(empty)).toMatchObject({ matches: 0, passages: [], has_more: false });
		expect(empty.content).toContain('matches="0"');
		expect(empty.content).not.toContain("only Token");
		const beyond = await read({ find: "token", offset: 100 });
		expect(found(beyond)).toMatchObject({ matches: 0, start: 15, has_more: false });
		expect(beyond.content).not.toContain('next="');
		expect(requests).toHaveLength(1);
	});

	it("JSON 不额外解码字符串，也不解释字段路径", async () => {
		const { read } = docs('{"escaped":"\\u4e2d","nested":{"name":"hello"}}', "application/json");
		for (const find of ["中", "$.nested.name"]) {
			const result = await read({ find });
			expect(found(result).matches, find).toBe(0);
		}
		expect(found(await read({ find: "\\u4e2d" })).matches).toBe(1);
	});

	it("readable 不搜索已移除的源码，source 显式查找属性和脚本", async () => {
		const html = '<html><body><main><h1>Guide</h1><p>This public paragraph explains the supported settings.</p></main><script>privateCall()</script></body></html>';
		const { read, requests } = docs(html, "text/html");
		const readable = await read({ find: "privateCall()" });
		expect(found(readable).matches).toBe(0);
		expect(requests).toHaveLength(1);
		const source = await read({ mode: "source", find: "privateCall()" });
		expect(found(source).matches).toBe(1);
		assertPassages(source, html, 2400);
		expect(requests).toHaveLength(2);
	});

	it("锚点先限定查找范围，source 则忽略锚点", async () => {
		const html = '<html><body><main><h2 id="auth">Authentication</h2><p>Use a Token here.</p><h2 id="errors">Errors</h2><p>OutsideToken is only here.</p></main></body></html>';
		const { read } = docs(html, "text/html", `${URL}#auth`);
		const inside = await read({ find: "token" });
		expect(found(inside).matches).toBe(1);
		expect(inside.details).toMatchObject({ anchor: "auth" });
		expect(inside.content).not.toContain("OutsideToken");
		const absent = await read({ find: "OutsideToken" });
		expect(found(absent).matches).toBe(0);
		const source = await read({ mode: "source", find: "OutsideToken" });
		expect(found(source).matches).toBe(1);
	});

	it("复用已读整页，换查找词和显式 offset 扩读均不重新下载", async () => {
		const body = "Token reference. Find the second name below.\n\nAnotherName appears here.";
		const { read, requests } = docs(body);
		await read();
		const result = await read({ find: "token" });
		const range = found(result).passages[0];
		if (range === undefined) throw new Error("missing passage");
		await read({ find: "AnotherName" });
		const expanded = await read({ offset: range.start });
		expect(expanded.details).toMatchObject({ snapshot: "hit", range: { kind: "read" } });
		expect(expanded.content).toContain(body);
		expect(requests).toHaveLength(1);
		await read();
		expect(requests).toHaveLength(2);
	});

	it("文本查找不下载主图或报告主动省略的媒体，真实 iframe 遗漏仍保留", async () => {
		const html = '<html><head><meta property="og:type" content="video.other"><meta property="og:image" content="/poster.png"></head><body><main><h1>Lesson</h1><p>The static transcript mentions Token usage.</p><iframe src="/player"></iframe></main></body></html>';
		const { read, requests } = docs(html, "text/html");
		const result = await read({ find: "token" });
		expect(result.media).toBeUndefined();
		expect(requests).toEqual([URL]);
		expect(result.details).toMatchObject({ completeness: "partial", omissions: [{ kind: "embedded_content", reason: "iframe_not_fetched" }], media: { returned: 0 } });
		expect(result.content).not.toContain("video_not_returned");
	});

	it("直接图片不搜索占位文字，并在响应头阶段取消图片 body", async () => {
		const stream = imageStream("image/png", async () => ({ done: true, value: undefined }));
		expectFailure(await docs(async () => stream.response).read({ find: "Image response" }), "UNSUPPORTED_CONTENT_TYPE");
		expect(stream.read).not.toHaveBeenCalled();
		expect(stream.cancel).toHaveBeenCalledOnce();
	});

	it.each(["audio/mpeg", "video/mp4"])("不为 find 增加 %s 解析", async (contentType) => {
		expectFailure(await docs("target", contentType).read({ find: "target" }), "UNSUPPORTED_CONTENT_TYPE");
	});

	it("查找缓存时也尊重已取消的调用", async () => {
		const { read, context } = docs("Token body");
		await read({ find: "token" });
		context.signal = AbortSignal.abort();
		const result = await read({ find: "token" });
		expectFailure(result, "ABORTED");
		expect(result.content).not.toContain("Token body");
	});
});
