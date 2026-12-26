import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import * as canvas from "@napi-rs/canvas";
import type { WebFetchParams } from "../../../../src/harness/tools/web/core/types.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { expectFailure, fetchPage, nextOffset, success } from "./fetch-fixture.ts";

vi.mock(import("@napi-rs/canvas"), async (load) => ({ ...await load() }));

const DOCUMENT_URL = "https://example.com/download";

async function fixture(name = "two-page.pdf") {
	return readFile(new URL(`../files/fixtures/read/${name}`, import.meta.url));
}

function pdfPage(bytes: Uint8Array, contentType = "application/pdf") {
	return fetchPage(DOCUMENT_URL, bytes, { contentType });
}

function changingDownload(body: string | Uint8Array) {
	const file = { body };
	const page = fetchPage(DOCUMENT_URL, async () => httpResponse(200, file.body, {
		"content-type": typeof file.body === "string" ? "text/plain" : "application/pdf",
	}));
	return { ...page, file };
}

describe("webfetch PDF", () => {
	it.each(["application/pdf", "application/octet-stream", "text/plain"])("根据 MIME 或字节识别无扩展名的 PDF: %s", async (mime) => {
		const { read } = pdfPage(await fixture(), mime);
		const result = await read();
		expect(success(result)).toMatchObject({ page_kind: "pdf", text_source: "pdf", format: "text", pdf: { pages: "1-2", total_pages: 2 }, snapshot: "created" });
		expect(result.content).toContain("[page 1]\nPage one");
		expect(result.content).toContain("[page 2]\nPage two");
		expect(result.content).toContain('partial="pdf_text_only"');
		expect(result.media).toBeUndefined();
	});

	it("按页读取、全文查找和按页看图复用同一下载，页面图片携带页码", async () => {
		const { read, requests } = pdfPage(await fixture());
		const first = await read({ pages: "2" });
		expect(first.content).toContain("Page two");
		expect(first.content).not.toContain("Page one");
		const found = await read({ find: "ONE" });
		expect(success(found)).toMatchObject({ snapshot: "hit", range: { kind: "find", matches: 1 } });
		expect(found.content).toContain("[page 1]");
		expect(found.content).toContain("Page one");
		const absent = await read({ pages: "2", find: "one" });
		expect(success(absent)).toMatchObject({ snapshot: "hit", range: { matches: 0 } });
		const image = await read({ mode: "image", pages: "2" });
		expect(success(image)).toMatchObject({ snapshot: "hit", format: "image", pdf: { pages: "2", total_pages: 2 }, media: { returned: 1 } });
		expect(image.media).toHaveLength(1);
		expect(image.media?.[0]).toMatchObject({ page: 2, mimeType: "image/png" });
		expect(Buffer.from(image.media?.[0]?.data ?? []).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
		expect(requests).toEqual([DOCUMENT_URL]);
		await read();
		expect(requests).toHaveLength(2);
	});

	it("同一 URL 从页面变为 PDF，选页、查找和续读不复用旧正文或源码", async () => {
		const { file, read, requests, webfetch } = changingDownload("Old page");
		await read();
		await read({ mode: "source" });
		webfetch.media.mode = "on";
		await read();
		file.body = await fixture();
		expect(success(await read())).toMatchObject({ page_kind: "pdf", snapshot: "created" });
		expect((await read({ pages: "2" })).content).toContain("[page 2]\nPage two");
		webfetch.media.mode = "off";
		expect(success(await read({ find: "one" }))).toMatchObject({ page_kind: "pdf", snapshot: "hit", range: { matches: 1 } });
		expect((await read({ offset: 5 })).content).toContain("[page 1]\none");
		expectFailure(await read({ mode: "source", find: "Old" }), "UNSUPPORTED_CONTENT_TYPE");
		expect(requests).toHaveLength(4);
	});

	it.each(["readable", "image"] as const)("同一 URL 变为源码页面后，未完成的 PDF %s 请求不能写回旧快照", async (mode) => {
		const { file, read, requests } = changingDownload(await fixture());
		expect(success(await read({ pages: "1" })).page_kind).toBe("pdf");
		const pending = read({ mode, pages: "2" });
		file.body = "New content";
		expect(success(await read({ mode: "source" })).format).toBe("source");
		expect(success(await pending)).toMatchObject({ page_kind: "pdf", snapshot: "hit" });
		expectFailure(await read({ pages: "1" }), "INVALID_ARGUMENT");
		expect(success(await read({ find: "New" }))).toMatchObject({ page_kind: "generic", range: { matches: 1 } });
		expect((await read({ offset: 4 })).content).toContain("content");
		expect(requests).toHaveLength(4);
	});

	it("补充 PDF 页文本不延长原下载的有效期", async () => {
		using clock = vi.spyOn(Date, "now").mockReturnValue(0);
		const { file, read, requests } = changingDownload(await fixture());
		await read({ pages: "1" });
		clock.mockReturnValue(9 * 60 * 1000);
		expect(success(await read({ pages: "2" })).snapshot).toBe("hit");
		file.body = "New content";
		clock.mockReturnValue(10 * 60 * 1000 + 1);
		expect(success(await read({ offset: 4 }))).toMatchObject({ snapshot: "refetched", page_kind: "generic" });
		expect(requests).toHaveLength(2);
	});

	it("同一 URL 的私网 PDF 与公网正文快照互不覆盖", async () => {
		const { file, read, requests, context } = changingDownload("Public page");
		await read();
		file.body = await fixture();
		context.privateNetworkGrant = { scope: "private", origin: "https://example.com", hostname: "example.com", addresses: [{ address: "10.0.0.1", family: 4 }] };
		expect(success(await read({ pages: "1" })).page_kind).toBe("pdf");
		delete context.privateNetworkGrant;
		expect(success(await read({ find: "Public" }))).toMatchObject({ snapshot: "hit", range: { matches: 1 } });
		expect(requests).toHaveLength(2);
	});

	it("离散页排序合并并裁剪结束页，偏移始终相对页选区文本", async () => {
		const { read } = pdfPage(await fixture());
		const first = await read({ pages: "2,1-9,2-" });
		expect(success(first).pdf?.pages).toBe("1-2");
		expect(first.content.indexOf("Page one")).toBeLessThan(first.content.indexOf("Page two"));
		const second = await read({ pages: "2", offset: 5 });
		expect(success(second)).toMatchObject({ snapshot: "hit", range: { start: 5, total: 10 } });
		expect(second.content).toContain("[page 2]\ntwo");
	});

	it("长 PDF 文本续读与多命中续查均返回可直接使用的 offset", async () => {
		const { read, webfetch, requests } = pdfPage(pdfDocument(["A".repeat(1600), "Target", "B".repeat(1600), "Target"]));
		webfetch.limits.default_output_chars = 1000;
		webfetch.limits.find_max_passages = 1;
		const first = await read();
		const offset = nextOffset(first);
		expect(offset).toBeGreaterThan(0);
		expect(offset).toBeLessThanOrEqual(1000);
		const second = await read({ offset });
		expect(success(second)).toMatchObject({ snapshot: "hit", range: { start: offset } });
		expect(second.content).toContain("[page 1]");
		const found = await read({ find: "Target" });
		expect(found.content).toContain("[page 2]");
		const next = nextOffset(found);
		const later = await read({ find: "Target", offset: next });
		expect(success(later)).toMatchObject({ range: { matches: 1, has_more: false } });
		expect(later.content).toContain("[page 4]");
		expect(requests).toHaveLength(1);
	});

	it("无文本层不假装完成全文搜索，仍可显式看图", async () => {
		const { read } = pdfPage(pdfDocument([""]));
		const result = await read({ find: "target" });
		expect(success(result)).toMatchObject({ completeness: "partial", omissions: [{ reason: "no_text_layer" }], range: { matches: 0 } });
		expect(result.content).toContain('Use mode="image"');
		const image = await read({ mode: "image" });
		expect(success(image)).toMatchObject({ snapshot: "hit", completeness: "complete", media: { returned: 1 } });
	});

	it("图片页数受限，next_pages 保留离散选区且不重新下载", async () => {
		const { read, requests } = pdfPage(pdfDocument(Array.from({ length: 25 }, () => "")));
		const first = await read({ mode: "image", pages: "1-18,20-22,24-25" });
		expect(success(first)).toMatchObject({ pdf: { pages: "1-18,20-21", next_pages: "22,24-25", total_pages: 25 }, media: { discovered: 23, returned: 20 } });
		const pages = success(first).pdf?.next_pages;
		if (pages === undefined) throw new Error("Missing page continuation");
		const second = await read({ mode: "image", pages });
		expect(success(second)).toMatchObject({ snapshot: "hit", pdf: { pages: "22,24-25" }, media: { returned: 3 } });
		expect(success(second).pdf).not.toHaveProperty("next_pages");
		expect(requests).toHaveLength(1);
	});

	it("文本解析页数受限，选页后仍可读取大文档", async () => {
		const { read } = pdfPage(pdfDocument(Array.from({ length: 501 }, () => "Page")));
		expectFailure(await read(), "INVALID_ARGUMENT");
		const selected = await read({ pages: "501" });
		expect(success(selected).pdf).toMatchObject({ pages: "501", total_pages: 501 });
	});

	it.each(["3", "2-1", "9007199254740992"])("拒绝不可用页范围: %s", async (pages) => {
		const { read } = pdfPage(await fixture());
		expectFailure(await read({ pages }), "INVALID_ARGUMENT");
	});

	it.each([
		{ mode: "image", find: "one" }, { mode: "image", offset: 0 },
	] satisfies Partial<WebFetchParams>[])("图片模式与文本参数互斥: %j", async (params) => {
		const { read, requests } = pdfPage(await fixture());
		expectFailure(await read(params), "INVALID_ARGUMENT");
		expect(requests).toHaveLength(0);
	});

	it("PDF 拒绝 source 和 URL fragment", async () => {
		const { read } = pdfPage(await fixture());
		expectFailure(await read({ mode: "source" }), "UNSUPPORTED_CONTENT_TYPE");
		expectFailure(await read({ url: `${DOCUMENT_URL}#page=2` }), "ANCHOR_NOT_FOUND");
	});

	it("非 PDF 在执行脚本前拒绝 pages，纯文本不提供 image 输出", async () => {
		const { read, requests } = fetchPage(DOCUMENT_URL, '<html><body><script src="/main.js"></script></body></html>', { contentType: "text/html" });
		expectFailure(await read({ pages: "1" }), "INVALID_ARGUMENT");
		expect(requests).toEqual([DOCUMENT_URL]);
		expectFailure(await fetchPage(DOCUMENT_URL, "A web page").read({ mode: "image" }), "UNSUPPORTED_CONTENT_TYPE");
	});

	it("模型无视觉能力或用户关闭媒体时拒绝图片模式，文本仍可读", async () => {
		const { read, context, webfetch } = pdfPage(await fixture());
		context.acceptsImages = false;
		expectFailure(await read({ mode: "image" }), "UNSUPPORTED_CONTENT_TYPE");
		context.acceptsImages = true;
		webfetch.media.mode = "off";
		expectFailure(await read({ mode: "image" }), "INVALID_ARGUMENT");
		expect(success(await read()).format).toBe("text");
	});

	it.each(["密码保护", "损坏"])("%s文档返回结构化解析错误", async kind => {
		const bytes = kind === "密码保护" ? await fixture("password.pdf") : Buffer.from("%PDF-1.7\ninvalid");
		expectFailure(await pdfPage(bytes).read(), "CONVERSION_FAILED");
	});

	it("转换前取消与缓存命中后取消均不返回 PDF 内容", async () => {
		const { read, context } = pdfPage(await fixture());
		await read();
		context.signal = AbortSignal.abort();
		expectFailure(await read({ pages: "1" }), "ABORTED");
		const controller = new AbortController();
		context.signal = controller.signal;
		context.onUpdate = (update) => { if (update.details.phase === "converting") controller.abort(); };
		expectFailure(await read(), "ABORTED");
	});

	it("页面渲染中超时不返回图片，下次请求仍可渲染", async () => {
		const { read } = pdfPage(await fixture());
		const request = { pages: "1", mode: "image" } as const;
		const deadline = new AbortController();
		const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
		const createCanvas = canvas.createCanvas;
		const spy = vi.spyOn(canvas, "createCanvas").mockImplementationOnce((...args) => {
			// 画布建好后，等 PDF.js 启动渲染任务再触发超时。
			queueMicrotask(() => deadline.abort());
			return createCanvas(...args);
		});
		try {
			const result = await read(request);
			expectFailure(result, "TIMEOUT");
			expect(result.media).toBeUndefined();
		} finally { spy.mockRestore(); timeout.mockRestore(); }
		expect((await read(request)).media).toHaveLength(1);
	});

	it("PDF 下载受响应大小限制", async () => {
		const { read, webfetch } = pdfPage(Buffer.concat([await fixture(), Buffer.alloc(65536, 32)]));
		webfetch.limits.response_bytes = 65536;
		expectFailure(await read(), "RESPONSE_TOO_LARGE");
	});
});

/** 生成有真实页树、内容流和交叉引用表的 PDF，覆盖空页、长文本和多页文档。 */
function pdfDocument(texts: string[]): Buffer {
	const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
	const kids: string[] = [];
	for (const text of texts) {
		const number = objects.length + 1;
		kids.push(`${number} 0 R`);
		objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 3 0 R >> >> /Contents ${number + 1} 0 R >>`);
		const lines = text.match(/.{1,80}/g) ?? [""];
		const stream = `BT /F1 1 Tf 2 TL 0 95 Td ${lines.map((line) => `(${line}) Tj T*`).join(" ")} ET`;
		objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	}
	objects[1] = `<< /Type /Pages /Count ${texts.length} /Kids [${kids.join(" ")}] >>`;
	let pdf = "%PDF-1.4\n";
	const offsets = [0];
	for (const [index, object] of objects.entries()) {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
	}
	const xref = pdf.length;
	pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
	pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
	pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(pdf);
}
