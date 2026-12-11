import { test, expect } from "@playwright/test";
import { guiSnapshot } from "../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

test("侧栏工具按排列方向移动，Tab 离开工具组", async ({ page }, info) => {
	const channel = await replayTranscript(page, guiSnapshot());
	try {
		const compact = info.project.name === "desktop";
		await page.getByRole("button", { name: compact ? "收起侧栏" : "菜单", exact: true }).click();
		const toolbar = page.getByRole("toolbar", { name: "侧栏工具" });
		await toolbar.getByRole("button", { name: "设置", exact: true }).press(compact ? "ArrowDown" : "ArrowRight");
		await expect(toolbar.getByRole("button", { name: "认证", exact: true })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(toolbar.locator(":focus")).toHaveCount(0);
	} finally { channel.close(); }
});

test("输入命令时可越过候选，经消息工具导航到模型选择器", async ({ page }) => {
	const channel = await replayTranscript(page, { ...guiSnapshot(), commands: [{ name: "note", description: "记录" }] });
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("/n");
		await expect(page.getByRole("button", { name: /^\/note / })).toBeVisible();
		await editor.press("Tab");
		await expect(page.getByRole("button", { name: "附件", exact: true })).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.getByRole("button", { name: /^工具：/ })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.getByRole("combobox", { name: "模型", exact: true })).toBeFocused();
		await expect(editor).toHaveValue("/n");
	} finally { channel.close(); }
});
