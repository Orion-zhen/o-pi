import { join } from "node:path";
import { readFile, stat, utimes, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { getAgentDir } from "../../../../src/harness/platform/storage/agent-paths.ts";
import { fileResult } from "../../../../src/harness/tools/files/workspace/calls.ts";
import { contentHash as sha256Version } from "../../../../src/harness/workspace/filesystem/services/text.ts";
import { createCrudTestContext } from "./crud-fixtures.ts";
import { expectFailure, expectSuccess } from "./result-fixtures.ts";

vi.mock(import("pdfjs-dist/legacy/build/pdf.mjs"), async (load) => ({ ...await load() }));

const { external, seed, seedRead, read, write, useConfig } = createCrudTestContext();

describe("read", () => {
	it("文件工具保护实际用户目录下的 auth.json，不影响项目同名文件", async () => {
		const path = join(getAgentDir(), "auth.json");
		await writeFile(path, "{}");
		await useConfig({ blocked_path: [] });
		expectFailure(await read({ path }), "PROTECTED_PATH");
		expectFailure(await write({ path, content: "overwrite" }), "PROTECTED_PATH");
		expectSuccess(await seedRead("auth.json", "{}"));
	});

	it("读到拼错的路径时仅建议可见的相似文件", async () => {
		await seed("src/main.ts", "main");
		await seed("src/maims.ts", "hidden");
		await seed(".piignore", "src/maims.ts\n");
		expectFailure(await read({ path: "src/maim.ts" }), {
			code: "FILE_NOT_FOUND", next: "Related paths: src/main.ts",
		});
	});

	async function expectNoSuggestion(path: string) {
		const result = expectFailure(await read({ path }), "FILE_NOT_FOUND");
		expect(result.error.next).toBeUndefined();
	}

	it("workspace 外路径不存在时不附加路径建议", () => expectNoSuggestion(external("main.ts")));
	it("空 workspace 没有相似文件时保持原始 FILE_NOT_FOUND 错误", () => expectNoSuggestion("missing-completely.ts"));

	it("远端读取结果的忽略标记和来源必须一致", async () => {
		const result = expectSuccess(await seedRead("note.txt", "note"));
		expect(fileResult("read", result)).toEqual(result);
		await seed(".piignore", "note.txt\n");
		expect(fileResult("read", await read({ path: "note.txt" }))).toMatchObject({ ignored: true, ignore_source: ".piignore" });
		for (const fields of [{ ignored: true }, { ignore_source: ".piignore" }, { ignored: false, ignore_source: ".piignore" }]) {
			expect(() => fileResult("read", { ...result, ...fields })).toThrow("Invalid remote read result");
		}
	});

	it("读取完整 UTF-8 文件并返回版本和元数据", async () => {
		const result = expectSuccess(await seedRead("a.txt", "one\ntwo\n"));
		expect(result).toMatchObject({
			path: "a.txt",
			segments: [{ content: "one\ntwo\n", start_line: 1, end_line: 2 }],
			total_lines: 2,
			encoding: "utf-8",
			newline: "lf",
			truncated: false,
			bom: false,
		});
		expect(result.version).toBe(sha256Version(Buffer.from("one\ntwo\n")));
	});

	it.each(["GIF", "GIF is an image format, but this is text.", "GIF89 is not a GIF signature."])("将 GIF 开头的普通文本按文本读取: %s", async (text) => {
		expect(await seedRead("gif.txt", text)).toMatchObject({
			segments: [{ content: text }], encoding: "utf-8",
		});
	});

	it("读取图片文件并返回模型可内联图片数据", async () => {
		const imageBytes = Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");
		const result = expectSuccess(await seedRead("pixel.gif", imageBytes));
		expect(result).toMatchObject({
			path: "pixel.gif",
			media_type: "image",
			mime_type: "image/gif",
			content: "Read image file pixel.gif [image/gif]",
			size_bytes: imageBytes.byteLength,
			image: {
				data: imageBytes.toString("base64"),
				mime_type: "image/gif",
			},
		});
		expect(result.version).toBe(sha256Version(imageBytes));

		for (const params of [{ path: "pixel.gif", lines: "1" }, { path: "pixel.gif", pages: "1" }]) {
			expectFailure(await read(params), "INVALID_OPERATION");
		}
	});

	it("BMP 通过 SDK 转换为 PNG 并保留转换提示", async () => {
		const bmp = Buffer.from("Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==", "base64");
		const result = await seedRead("图片/pixel.bmp", bmp);
		expect(result).toMatchObject({
			mime_type: "image/bmp", image: { mime_type: "image/png", data: expect.stringMatching(/^iVBORw0KGgo/) },
			content: "Read image file 图片/pixel.bmp [image/png]\n[Image converted from image/bmp to image/png.]",
			hints: ["[Image converted from image/bmp to image/png.]"],
		});
	});

	it("即使只请求局部行范围也拒绝超过 read 单文件上限的文件", async () => {
		await useConfig({ limits: { read_max_file_bytes: 1024 } });
		const content = "x".repeat(1024);
		expect(await seedRead("exact.txt", content)).toMatchObject({ segments: [{ content }], size_bytes: 1024 });
		expectFailure(await seedRead("oversized.txt", `${content}\n`, { lines: "1" }), {
			code: "OUTPUT_LIMIT_EXCEEDED", path: "oversized.txt", details: { limit: 1024, size: 1025 },
		});
	});

	it.each([
		["2", "two\n", 2],
		["2-", "two\nthree\n", 3],
		["2-99", "two\nthree\n", 3],
	] as const)("按行范围 %s 读取", async (lines, content, end_line) => {
		expect(await seedRead("a.txt", "one\ntwo\nthree\n", { lines })).toMatchObject({
			segments: [{ content, start_line: 2, end_line }], total_lines: 3, truncated: false,
		});
	});

	it("处理空文件、无尾部换行、CRLF 和 UTF-8 BOM", async () => {
		const cases = [
			[{ path: "empty.txt" }, "", { segments: [{ content: "", start_line: 1, end_line: 0 }], total_lines: 0, newline: "none" }],
			[{ path: "nonewline.txt" }, "one", { segments: [{ content: "one" }], total_lines: 1, newline: "none" }],
			[{ path: "crlf.txt" }, "one\r\ntwo\r\n", { newline: "crlf" }],
			[{ path: "mixed.txt", lines: "2-3" }, "one\rtwo\r\nthree\nfour", {
				segments: [{ content: "two\r\nthree\n" }], total_lines: 4, newline: "mixed",
			}],
			[{ path: "bom.txt" }, "\ufeffone\n", { segments: [{ content: "one\n" }], bom: true }],
		] as const;
		for (const [{ path }, source] of cases) await seed(path, source);
		for (const [params, , expected] of cases) expect(await read(params), params.path).toMatchObject(expected);
	});

	it("截断时返回 continuation", async () => {
		await useConfig({ limits: { read_lines: 2 } });
		const result = await seedRead("big.txt", "one\ntwo\nthree\n");
		expect(result).toMatchObject({ truncated: true, continuation: { lines: "3" }, segments: [{ end_line: 2 }] });
	});

	it("文本拒绝页范围", async () => {
		expectFailure(await seedRead("a.txt", "one\n", { pages: "1" }), "INVALID_OPERATION");
	});

	it("拒绝不支持的二进制内容和非法 UTF-8", async () => {
		await seed("binary.bin", Buffer.from([0, 1, 2]));
		await seed("bad.txt", Buffer.from([0xc3, 0x28]));
		expectFailure(await read({ path: "binary.bin" }), "BINARY_FILE_UNSUPPORTED");
		expectFailure(await read({ path: "bad.txt" }), "ENCODING_UNSUPPORTED");
	});

	it("内容变化会改变 version，read 不修改内容或 mtime", async () => {
		const file = await seed("a.txt", "one\n");
		const oldDate = new Date("2020-01-01T00:00:00Z");
		await utimes(file, oldDate, oldDate);
		const first = expectSuccess(await read({ path: "a.txt" }));
		const afterReadBytes = await readFile(file);
		const afterReadStat = await stat(file);
		const second = expectSuccess(await seedRead("a.txt", "two\n"));
		expect(afterReadBytes.toString("utf8")).toBe("one\n");
		expect(afterReadStat.mtimeMs).toBeLessThan(oldDate.getTime() + 1000);
		expect(first.version).not.toBe(second.version);
	});
});

describe("read PDF 页面", () => {
	it("通过真实 PDF.js 路径返回页面图片、metadata、标签和版本", async () => {
		const bytes = await pdfFixture("two-page.pdf");
		const result = await seedRead("document.pdf", bytes);
		expect(result).toMatchObject({
			path: "document.pdf",
			media_type: "pdf",
			mime_type: "application/pdf",
			size_bytes: bytes.byteLength,
			total_pages: 2,
			truncated: false,
			metadata: { title: "Stage 2 PDF", author: "Pi Tests", pdf_version: "1.7" },
			pages: ["i", "A-1"].map((label, index) => ({
				number: index + 1, label, width_points: 300, height_points: 200, image: { mime_type: "image/png" },
			})),
		});
		if (!("pages" in result)) throw new Error("缺少 PDF 页面");
		expect(result.version).toBe(sha256Version(bytes));
		for (const page of result.pages) {
			expect(Buffer.from(page.image.data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
		}
	});

	it("加载 PDF 时取消返回 OPERATION_ABORTED，后续读取不受影响", async () => {
		const params = { path: "document.pdf", pages: "1" };
		await seed(params.path, await pdfFixture("two-page.pdf"));
		const controller = new AbortController();
		const getDocument = pdfjs.getDocument;
		const started = Promise.withResolvers<ReturnType<typeof getDocument>>();
		const spy = vi.spyOn(pdfjs, "getDocument").mockImplementationOnce((input) => {
			const task = getDocument(input);
			started.resolve(task);
			return task;
		});
		try {
			const pending = read(params, controller.signal);
			const loading = await started.promise;
			controller.abort();
			await expect(loading.promise).rejects.toThrow();
			expectFailure(await pending, "OPERATION_ABORTED");
		} finally { spy.mockRestore(); }
		expect(await read(params)).toMatchObject({ pages: [{ number: 1 }] });
	});

	it("按页数上限返回续读范围，再读取剩余页面", async () => {
		await useConfig({ limits: { read_pdf_pages: 1 } });
		const first = await seedRead("range.pdf", await pdfFixture("two-page.pdf"), { pages: "2,1" });
		expect(first).toMatchObject({ pages: [{ number: 1 }], truncated: true, continuation: { pages: "2" } });
		if (!("pages" in first) || !first.continuation) throw new Error("缺少续读页码");
		expect(await read({ path: "range.pdf", pages: first.continuation.pages }))
			.toMatchObject({ pages: [{ number: 2, label: "A-1" }], truncated: false });
		expectFailure(await read({ path: "range.pdf", pages: "3" }), "INVALID_PATH");
		expectFailure(await read({ path: "range.pdf", lines: "1" }), "INVALID_OPERATION");
	});

	it("读取加密和损坏的 PDF 返回解析错误", async () => {
		await seed("locked.pdf", await pdfFixture("password.pdf"));
		await seed("broken.pdf", "%PDF-1.7\ntruncated");
		for (const [file, reason] of [["locked.pdf", "password-required"], ["broken.pdf", "invalid-document"]] as const) {
			expectFailure(await read({ path: file }), {
				code: "BINARY_FILE_UNSUPPORTED", details: { stage: "parse", reason },
			});
		}
	});

	it("超大页面保持原始尺寸信息，返回的图片受像素上限约束", async () => {
		const result = await seedRead("large.pdf", await pdfFixture("huge-page.pdf"));
		expect(result).toMatchObject({ pages: [{ width_points: 1_000_000_000, height_points: 500_000_000 }] });
		if (!("pages" in result) || !result.pages[0]) throw new Error("缺少页面图片");
		const png = Buffer.from(result.pages[0].image.data, "base64");
		expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2000, 1000]);
	});
});

async function pdfFixture(name: string): Promise<Buffer> {
	return await readFile(new URL(`./fixtures/read/${name}`, import.meta.url));
}
