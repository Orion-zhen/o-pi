import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { prepareAttachments } from "@/features/chat/composer/attachments.ts";

it("上传 PDF 时提示改用后端文件路径", async () => {
	const pdf = await readFile("tests/harness/tools/files/fixtures/read/two-page.pdf");
	const file = new File([pdf], "document.pdf", { type: "application/pdf" });
	await expect(prepareAttachments([file], new AbortController().signal)).rejects.toThrow("请引用后端文件路径");
});
