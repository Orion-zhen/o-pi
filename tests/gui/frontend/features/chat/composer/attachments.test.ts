import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { incomingFiles } from "@/connection/android.ts";
import { FILE_HEADER_SIZE } from "../../../../../../src/harness/platform/media/file-content.ts";
import { prepareAttachments } from "@/features/chat/composer/attachments.ts";

afterEach(() => vi.unstubAllGlobals());

it("上传较长的中文文本附件时保留完整内容", async () => {
	const text = "工作区配置说明\n".repeat(500);
	const file = new File([text], "notes.txt");
	const { files } = await prepareAttachments([file], new AbortController().signal);
	expect(files).toMatchObject([{ text, size: file.size }]);
});

it("原生文件选择器可将 PDF 和无法解码的二进制文件作为路径引用，文本仍作为附件", async () => {
	const pdf = await readFile("tests/harness/tools/files/fixtures/read/two-page.pdf");
	const text = "文本".repeat(FILE_HEADER_SIZE);
	const cancel = vi.fn();
	const header = new Uint8Array(FILE_HEADER_SIZE);
	header.set(pdf.subarray(0, header.length));
	const stream = new ReadableStream({
		start(controller) { controller.enqueue(header.slice(0, 3)); controller.enqueue(header.slice(3)); },
		pull() { throw new Error("PDF 不应读取正文"); }, cancel,
	}, { highWaterMark: 0 });
	const bytes = new TextEncoder().encode(text);
	const body = new ReadableStream({ start(controller) {
		controller.enqueue(bytes.slice(0, FILE_HEADER_SIZE));
		controller.enqueue(bytes.slice(FILE_HEADER_SIZE));
		controller.close();
	} });
	const incoming = (body: BodyInit, name: string) => new Response(body, { headers: { "X-Name": encodeURIComponent(name) } });
	vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(incoming(stream, "a.pdf"))
		.mockResolvedValueOnce(incoming(body, "中文 文本.txt"))
		.mockResolvedValueOnce(incoming("\0", "c.bin")));
	const bridge = Object.assign(new EventTarget(), {
		postMessage(data: string) {
			const { id } = JSON.parse(data);
			bridge.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ kind: "path", id, path: `/folder/${id}` }) }));
		},
	});
	const { signal } = new AbortController();
	const result = await prepareAttachments(incomingFiles(bridge, [1, 2, 3], "/folder", signal), signal);
	expect(cancel).toHaveBeenCalledOnce();
	expect(result.references).toEqual(["/folder/1", "/folder/3"]);
	expect(result.files).toMatchObject([{ name: "中文 文本.txt", text }]);
});

it("上传 PDF 时提示改用后端文件路径", async () => {
	const pdf = await readFile("tests/harness/tools/files/fixtures/read/two-page.pdf");
	const file = new File([pdf], "document.pdf", { type: "application/pdf" });
	await expect(prepareAttachments([file], new AbortController().signal)).rejects.toThrow("请引用后端文件路径");
});
