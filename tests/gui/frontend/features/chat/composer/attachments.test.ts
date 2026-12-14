import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { prepareAttachments } from "@/features/chat/composer/attachments.ts";

it("上传较长的中文文本附件时保留完整内容", async () => {
	const text = "工作区配置说明\n".repeat(500);
	const file = new File([text], "notes.txt");
	const { files } = await prepareAttachments([file], new AbortController().signal);
	expect(files).toMatchObject([{ text, size: file.size }]);
});

it("上传 PDF 时提示改用后端文件路径", async () => {
	const pdf = await readFile("tests/harness/tools/files/fixtures/read/two-page.pdf");
	const file = new File([pdf], "document.pdf", { type: "application/pdf" });
	await expect(prepareAttachments([file], new AbortController().signal)).rejects.toThrow("请引用后端文件路径");
});
