import { expect, type Page } from "@playwright/test";

export async function exerciseRichTools(page: Page) {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("查找并阅读聊天界面设计参考");
	await editor.press("ControlOrMeta+Enter");
	await page.getByRole("button", { name: "允许一次", exact: true }).click();
	await expect(page.locator(".reply-answer")).toContainText("让用户专注于最终回复");
	for (const label of ["搜索网页", "读取网页"])
		await expect(page.locator(".tool-activity").filter({ has: page.getByText(label, { exact: true }) })).toHaveAttribute("data-state", "completed");
}
