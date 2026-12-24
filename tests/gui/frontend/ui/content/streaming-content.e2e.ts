import { configureModel } from "../../../../helpers/model-fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../helpers/fixture.ts";
import { startModelServer } from "../../../../helpers/model-server.ts";

let model: Awaited<ReturnType<typeof startModelServer>>;
test.beforeEach(async ({ workspace: { agentDir } }) => {
	model = await startModelServer(() => ({ text: "", chunks: ["```ts\nconst answer = 42;\n```\n\n", ...Array.from({ length: 30 }, (_, index) => `正文-${index} `)], intervalMs: 80 }));
	await configureModel(agentDir, model.url, "stream-test", { reasoning: false });
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
});
test.afterEach(async () => { await model?.close(); });

test("流式追加正文和完成高亮后保持代码块复制按钮的焦点", async ({ gui: { page } }) => {
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("输出代码及说明");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	const code = page.locator(".reply-answer .code-block").first();
	await expect(code).toContainText("const answer = 42;");
	const copy = code.getByRole("button", { name: "复制ts" });
	await copy.focus();
	await expect(page.locator('.assistant-reply[data-state="running"]')).toBeVisible();
	await expect(page.locator('.assistant-reply[data-state="completed"]')).toContainText("正文-29");
	await expect(copy).toBeFocused();
	await expect(code.locator(".token").first()).toBeVisible();
});
