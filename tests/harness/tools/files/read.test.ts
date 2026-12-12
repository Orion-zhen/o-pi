import { mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { contentHash as sha256Version } from "../../../../src/harness/workspace/filesystem/services/text.ts";
import { createCrudTestContext } from "./crud-fixtures.ts";
import { expectFailure } from "./result-fixtures.ts";

vi.mock(import("pdfjs-dist/legacy/build/pdf.mjs"), async (load) => ({ ...await load() }));

const testContext = createCrudTestContext();
let workspace: string;
let outside: string;

beforeEach(() => {
	workspace = testContext.workspace;
	outside = testContext.outside;
});

describe("read", () => {
	it("读到拼错的路径时仅建议可见的相似文件", async () => {
		await mkdir(path.join(workspace, "src"));
		await writeFile(path.join(workspace, "src/main.ts"), "main");
		await writeFile(path.join(workspace, "src/maims.ts"), "hidden");
		await writeFile(path.join(workspace, ".piignore"), "src/maims.ts\n");
		expectFailure(await testContext.read({ path: "src/maim.ts" }), {
			code: "FILE_NOT_FOUND", next: "Related paths: src/main.ts",
		});
	});

	it("workspace 外路径不存在时不附加路径建议", async () => {
		const result = expectFailure(await testContext.read({ path: path.join(outside, "main.ts") }), "FILE_NOT_FOUND");
		expect(result.error.next).toBeUndefined();
	});

	it("空 workspace 没有相似文件时保持原始 FILE_NOT_FOUND 错误", async () => {
		const result = expectFailure(await testContext.read({ path: "missing-completely.ts" }), "FILE_NOT_FOUND");
		expect(result.error.next).toBeUndefined();
	});

	it("读取完整 UTF-8 文件并返回版本和元数据", async () => {
		await writeFile(path.join(workspace, "a.txt"), "one\ntwo\n", "utf8");
		const result = await testContext.read({ path: "a.txt" });
		expect(result).toMatchObject({
			path: "a.txt",
			segments: [{ content: "one\ntwo\n", start_line: 1, end_line: 2 }],
			total_lines: 2,
			encoding: "utf-8",
			newline: "lf",
			truncated: false,
			bom: false,
		});
		if ("version" in result) expect(result.version).toBe(sha256Version(Buffer.from("one\ntwo\n")));
	});

	it.each(["GIF", "GIF is an image format, but this is text.", "GIF89 is not a GIF signature."])("将 GIF 开头的普通文本按文本读取: %s", async (text) => {
		await writeFile(path.join(workspace, "gif.txt"), text);
		expect(await testContext.read({ path: "gif.txt" })).toMatchObject({
			segments: [{ content: text }], encoding: "utf-8",
		});
	});

	it("读取图片文件并返回模型可内联图片数据", async () => {
		const imageBytes = Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");
		await writeFile(path.join(workspace, "pixel.gif"), imageBytes);
		const result = await testContext.read({ path: "pixel.gif" });
		expect(result).toMatchObject({
			path: "pixel.gif",
			media_type: "image",
			mime_type: "image/gif",
			content: "Read image file [image/gif]",
			size_bytes: imageBytes.byteLength,
			image: {
				data: imageBytes.toString("base64"),
				mime_type: "image/gif",
			},
		});
		if ("version" in result) expect(result.version).toBe(sha256Version(imageBytes));

		for (const params of [{ path: "pixel.gif", lines: "1" }, { path: "pixel.gif", pages: "1" }]) {
			expectFailure(await testContext.read(params), "INVALID_OPERATION");
		}
	});

	it("BMP 通过 SDK 转换为 PNG 并保留转换提示", async () => {
		const bmp = Buffer.from("Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==", "base64");
		await writeFile(path.join(workspace, "pixel.bmp"), bmp);
		const result = await testContext.read({ path: "pixel.bmp" });
		expect(result).toMatchObject({
			mime_type: "image/bmp", image: { mime_type: "image/png", data: expect.stringMatching(/^iVBORw0KGgo/) },
			hints: ["[Image converted from image/bmp to image/png.]"],
		});
	});

	it("即使只请求局部行范围也拒绝超过 read 单文件上限的文件", async () => {
		await testContext.useConfig({ limits: { read_max_file_bytes: 1024 } });
		await writeFile(path.join(workspace, "exact.txt"), "x".repeat(1024));
		expect(await testContext.read({ path: "exact.txt" })).toMatchObject({
			segments: [{ content: "x".repeat(1024) }],
			size_bytes: 1024,
		});
		await writeFile(path.join(workspace, "oversized.txt"), `${"x".repeat(1024)}\n`);
		expect(await testContext.read({ path: "oversized.txt", lines: "1" })).toMatchObject({
			status: "failed",
			error: {
				code: "OUTPUT_LIMIT_EXCEEDED",
				path: "oversized.txt",
				details: { limit: 1024, size: 1025 },
			},
		});
	});

	it.each([
		["2", { segments: [{ content: "two\n", start_line: 2, end_line: 2 }], total_lines: 3 }],
		["2-", { segments: [{ content: "two\nthree\n", start_line: 2, end_line: 3 }], total_lines: 3 }],
		["2-99", { segments: [{ content: "two\nthree\n", start_line: 2, end_line: 3 }], total_lines: 3, truncated: false }],
	] as const)("按行范围 %s 读取", async (lines, expected) => {
		await writeFile(path.join(workspace, "a.txt"), "one\ntwo\nthree\n", "utf8");
		expect(await testContext.read({ path: "a.txt", lines })).toMatchObject(expected);
	});

	it("处理空文件、无尾部换行、CRLF 和 UTF-8 BOM", async () => {
		await writeFile(path.join(workspace, "empty.txt"), "");
		await writeFile(path.join(workspace, "nonewline.txt"), "one");
		await writeFile(path.join(workspace, "crlf.txt"), "one\r\ntwo\r\n");
		await writeFile(path.join(workspace, "mixed.txt"), "one\rtwo\r\nthree\nfour");
		await writeFile(path.join(workspace, "bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("one\n")]));
		expect(await testContext.read({ path: "empty.txt" })).toMatchObject({
			segments: [{ content: "", start_line: 1, end_line: 0 }],
			total_lines: 0,
			newline: "none",
		});
		expect(await testContext.read({ path: "nonewline.txt" })).toMatchObject({
			segments: [{ content: "one" }],
			total_lines: 1,
			newline: "none",
		});
		expect(await testContext.read({ path: "crlf.txt" })).toMatchObject({ newline: "crlf" });
		expect(await testContext.read({ path: "mixed.txt", lines: "2-3" })).toMatchObject({
			segments: [{ content: "two\r\nthree\n" }], total_lines: 4, newline: "mixed",
		});
		expect(await testContext.read({ path: "bom.txt" })).toMatchObject({ segments: [{ content: "one\n" }], bom: true });
	});

	it("截断时返回 continuation", async () => {
		await testContext.useConfig({ limits: { read_lines: 2 } });
		await writeFile(path.join(workspace, "big.txt"), "one\ntwo\nthree\n");
		const result = await testContext.read({ path: "big.txt" });
		expect(result).toMatchObject({ truncated: true, continuation: { lines: "3" }, segments: [{ end_line: 2 }] });
	});

	it("文本拒绝页范围", async () => {
		await writeFile(path.join(workspace, "a.txt"), "one\n");
		expectFailure(await testContext.read({ path: "a.txt", pages: "1" }), "INVALID_OPERATION");
	});

	it("拒绝不支持的二进制内容和非法 UTF-8", async () => {
		await writeFile(path.join(workspace, "binary.bin"), Buffer.from([0, 1, 2]));
		await writeFile(path.join(workspace, "bad.txt"), Buffer.from([0xc3, 0x28]));
		expectFailure(await testContext.read({ path: "binary.bin" }), "BINARY_FILE_UNSUPPORTED");
		expectFailure(await testContext.read({ path: "bad.txt" }), "ENCODING_UNSUPPORTED");
	});

	it("内容变化会改变 version，read 不修改内容或 mtime", async () => {
		const file = path.join(workspace, "a.txt");
		await writeFile(file, "one\n");
		const oldDate = new Date("2020-01-01T00:00:00Z");
		await utimes(file, oldDate, oldDate);
		const first = await testContext.read({ path: "a.txt" });
		const afterReadBytes = await readFile(file);
		const afterReadStat = await stat(file);
		await writeFile(file, "two\n");
		const second = await testContext.read({ path: "a.txt" });
		expect(afterReadBytes.toString("utf8")).toBe("one\n");
		expect(afterReadStat.mtimeMs).toBeLessThan(oldDate.getTime() + 1000);
		if ("version" in first && "version" in second) expect(first.version).not.toBe(second.version);
	});
});

describe("read PDF 页面", () => {
	it("通过真实 PDF.js 路径返回页面图片、metadata、标签和版本", async () => {
		const bytes = await pdfFixture("two-page.pdf");
		await writeFile(path.join(workspace, "document.pdf"), bytes);

		const result = await testContext.read({ path: "document.pdf" });
		expect(result).toMatchObject({
			path: "document.pdf",
			media_type: "pdf",
			mime_type: "application/pdf",
			size_bytes: bytes.byteLength,
			total_pages: 2,
			truncated: false,
			metadata: { title: "Stage 2 PDF", author: "Pi Tests", pdf_version: "1.7" },
			pages: [
				{ number: 1, label: "i", width_points: 300, height_points: 200, image: { mime_type: "image/png" } },
				{ number: 2, label: "A-1", width_points: 300, height_points: 200, image: { mime_type: "image/png" } },
			],
		});
		if (!("status" in result)) {
			expect(result.version).toBe(sha256Version(bytes));
			if ("media_type" in result && result.media_type === "pdf") {
				for (const page of result.pages) expect(Buffer.from(page.image.data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
			}
		}
	});

	it("加载 PDF 时取消返回 OPERATION_ABORTED，后续读取不受影响", async () => {
		const params = { path: "document.pdf", pages: "1" };
		await writeFile(path.join(workspace, params.path), await pdfFixture("two-page.pdf"));
		const controller = new AbortController();
		const getDocument = pdfjs.getDocument;
		const started = Promise.withResolvers<ReturnType<typeof getDocument>>();
		const spy = vi.spyOn(pdfjs, "getDocument").mockImplementationOnce((input) => {
			const task = getDocument(input);
			started.resolve(task);
			return task;
		});
		try {
			const pending = testContext.read(params, controller.signal);
			const loading = await started.promise;
			controller.abort();
			await expect(loading.promise).rejects.toThrow();
			expectFailure(await pending, "OPERATION_ABORTED");
		} finally { spy.mockRestore(); }
		expect(await testContext.read(params)).toMatchObject({ pages: [{ number: 1 }] });
	});

	it("按页数上限返回续读范围，再读取剩余页面", async () => {
		await testContext.useConfig({ limits: { read_pdf_pages: 1 } });
		await writeFile(path.join(workspace, "range.pdf"), await pdfFixture("two-page.pdf"));
		const first = await testContext.read({ path: "range.pdf", pages: "2,1" });
		expect(first).toMatchObject({ pages: [{ number: 1 }], truncated: true, continuation: { pages: "2" } });
		if (!("pages" in first) || !first.continuation) throw new Error("缺少续读页码");
		expect(await testContext.read({ path: "range.pdf", pages: first.continuation.pages }))
			.toMatchObject({ pages: [{ number: 2, label: "A-1" }], truncated: false });
		expectFailure(await testContext.read({ path: "range.pdf", pages: "3" }), "INVALID_PATH");
		expectFailure(await testContext.read({ path: "range.pdf", lines: "1" }), "INVALID_OPERATION");
	});

	it("读取加密和损坏的 PDF 返回解析错误", async () => {
		await writeFile(path.join(workspace, "locked.pdf"), await pdfFixture("password.pdf"));
		await writeFile(path.join(workspace, "broken.pdf"), "%PDF-1.7\ntruncated");
		for (const [file, reason] of [["locked.pdf", "password-required"], ["broken.pdf", "invalid-document"]] as const) {
			expectFailure(await testContext.read({ path: file }), {
				code: "BINARY_FILE_UNSUPPORTED", details: { stage: "parse", reason },
			});
		}
	});

	it("超大页面保持原始尺寸信息，返回的图片受像素上限约束", async () => {
		await writeFile(path.join(workspace, "large.pdf"), await pdfFixture("huge-page.pdf"));
		const result = await testContext.read({ path: "large.pdf" });
		expect(result).toMatchObject({ pages: [{ width_points: 1_000_000_000, height_points: 500_000_000 }] });
		if (!("pages" in result) || !result.pages[0]) throw new Error("缺少页面图片");
		const png = Buffer.from(result.pages[0].image.data, "base64");
		expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2000, 1000]);
	});
});

async function pdfFixture(name: string): Promise<Buffer> {
	return await readFile(new URL(`./fixtures/read/${name}`, import.meta.url));
}
