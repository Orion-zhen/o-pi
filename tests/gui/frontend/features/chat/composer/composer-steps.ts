import { expect, type Page } from "@playwright/test";

export async function exerciseSuggestions(page: Page) {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	const card = page.locator(".composer-card");
	const suggestions = card.getByRole("list", { name: "输入建议", exact: true });
	const height = await card.evaluate((element) => element.clientHeight);
	await editor.fill("/");
	await expect(suggestions.getByRole("button", { name: /^\/compact / })).toBeVisible();
	await expect(suggestions.getByRole("button", { name: /^\/(new|name|model|usage|export|quit) / })).toHaveCount(0);
	await editor.fill("/prun");
	await expect(suggestions).toBeVisible();
	await expect.poll(() => card.evaluate((element) => element.clientHeight)).toBeGreaterThan(height);
	await editor.press("Tab");
	await expect(suggestions.getByRole("button", { name: /^\/prune / })).toBeFocused();
	await page.keyboard.press("Enter");
	const restore = suggestions.getByRole("button", { name: "restore", exact: true });
	await expect(restore).toBeVisible();
	await expect(editor).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(suggestions.getByRole("button", { name: "force", exact: true })).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(restore).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(editor).toHaveValue("/prune restore");
	await editor.fill("检查\n@inp");
	await editor.press("Tab");
	const file = suggestions.getByRole("button", { name: "input.ts", exact: true });
	await expect(file).toBeVisible();
	await expect(editor).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(editor).toHaveJSProperty("selectionStart", 2);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Tab");
	await expect(file).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(editor).toHaveValue("检查\n@input.ts ");
	await editor.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true });
	await expect(page.locator(".message.user")).toHaveCount(0);
}

export async function exerciseComposerRunning(page: Page) {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });
	await editor.fill("验证停止输出");
	await send.click();
	const tool = page.locator(".activity-summary").filter({ has: page.getByText("运行", { exact: true }) });
	await expect(tool).toContainText("执行中");
	await editor.fill("引导消息");
	await send.click();
	await page.getByRole("button", { name: /^当前：Steering/ }).click();
	await editor.fill("跟进消息");
	await send.click();
	const queue = page.getByRole("list", { name: "待发送消息", exact: true });
	await expect(queue.locator(".queue-message")).toHaveText(["引导消息", "跟进消息"]);
	await expect(queue.locator(".queue-kind")).toHaveText(["引导", "跟进"]);
	await page.getByRole("button", { name: "清空队列", exact: true }).click();
	await expect(queue).toHaveCount(0);
	await page.getByRole("button", { name: "暂停", exact: true }).click();
	await page.getByRole("button", { name: "停止", exact: true }).click();
	await expect(tool).toContainText("已停止");
	await expect(send).toBeDisabled();
}
