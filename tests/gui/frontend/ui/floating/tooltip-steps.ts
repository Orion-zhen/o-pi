import { expect, type Page } from "@playwright/test";

export async function exerciseTooltips(page: Page) {
	const tooltip = page.getByRole("tooltip");
	const counter = page.getByRole("button", { name: /^工具：可用/ });
	await counter.hover();
	await expect(tooltip).toHaveText("工具 · 普通模式");
	await counter.click();
	const panel = page.getByRole("dialog");
	const close = panel.getByRole("button", { name: "关闭面板" });
	await close.hover();
	await expect(tooltip).toHaveText("关闭面板");
	await close.press("Enter");
	await expect(panel).not.toBeVisible();

	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("验证悬停提示");
	await editor.press("ControlOrMeta+Enter");
	await expect(page.locator(".reply-answer")).toContainText("GUI 验证完成");
	await page.getByRole("button", { name: /^本轮过程/ }).click();
	await page.getByRole("button", { name: /^思考与工具.*工具调用/ }).first().click();
	const summary = page.getByRole("button", { name: /^读取.*input\.ts/ });
	await summary.hover();
	await expect(tooltip).toHaveText("read");
	await summary.click();
	await expect(summary).toHaveAttribute("aria-expanded", "true");
	await expect(tooltip).not.toBeVisible();

	const handle = page.getByRole("separator", { name: "调整左侧栏宽度", exact: true });
	await handle.hover();
	await expect(tooltip).toHaveText("拖动调整 · 双击重置");
	await page.mouse.down();
	await expect(tooltip).not.toBeVisible();
	await page.mouse.up();
}
