import { test, expect, type Locator } from "@playwright/test";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { openSettings, settingsCategoryPanel } from "../../helpers/settings-steps.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

async function expectFullScreen(dialog: Locator) {
	await expect.poll(() => dialog.evaluate(element => {
		const layer = element.parentElement;
		return element instanceof HTMLElement && layer && element.offsetWidth === layer.clientWidth && element.offsetHeight === layer.clientHeight
			&& element.scrollWidth <= element.clientWidth;
	})).toBe(true);
}

test("紧凑设置按分类进入，Esc 和 Android 返回逐级处理详情、未保存确认与焦点", async ({ page }, info) => {
	test.skip(info.project.name !== "phone");
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const dialog = await openSettings(page);
		const index = dialog.getByRole("navigation", { name: "设置分类" });
		const row = index.getByRole("group", { name: "使用偏好" }).getByRole("button", { name: "界面外观" });
		const editor = settingsCategoryPanel(page, "界面外观");
		await expect(row).toBeVisible();
		await expectFullScreen(dialog);
		await expect(editor).toBeHidden();
		await row.press("Enter");
		await expect(editor).toBeFocused();
		await expect(index).toBeHidden();
		const material = editor.getByRole("switch", { name: "磨砂材质" });
		const checked = await material.isChecked();
		await material.press("Space");
		const androidBack = () => page.evaluate(() => (document.activeElement ?? document).dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
		expect(await androidBack()).toBe(false);
		await expect(row).toBeFocused();
		await expect(row).toHaveAccessibleDescription("未保存");
		await page.keyboard.press("Escape");
		const confirmation = page.getByRole("dialog", { name: "放弃未保存的设置？" });
		await expect(confirmation.getByRole("button", { name: "继续编辑" })).toBeFocused();
		expect(await confirmation.evaluate(element => element instanceof HTMLElement && element.offsetWidth < innerWidth && element.offsetHeight < innerHeight)).toBe(true);
		expect(await androidBack()).toBe(false);
		await expect(row).toBeFocused();
		await row.press("Space");
		await expect(material).toBeChecked({ checked: !checked });
		await page.keyboard.press("Escape");
		await expect(row).toBeFocused();
		await dialog.getByRole("button", { name: "放弃", exact: true }).click();
		expect(await androidBack()).toBe(false);
		await expect(dialog).toHaveCount(0);
	} finally { channel.close(); }
});

test("宽屏双栏缩放为分级导航再还原时保留分类、表单焦点和草稿", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const dialog = await openSettings(page);
		await expect(dialog.getByRole("tab", { name: "界面外观", selected: true })).toBeVisible();
		const tab = dialog.getByRole("tab", { name: "桌面应用" });
		await tab.press("Enter");
		const toggle = dialog.getByRole("switch", { name: "Web 访问", exact: true });
		const checked = await toggle.isChecked();
		await toggle.press("Space");
		await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
		const back = dialog.getByRole("button", { name: "返回设置分类" });
		await expect(back).toBeVisible();
		await expectFullScreen(dialog);
		await expect(toggle).toBeFocused();
		await expect(toggle).toBeChecked({ checked: !checked });
		await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
		await expect(tab).toHaveAttribute("aria-selected", "true");
		await expect(toggle).toBeFocused();
		await page.setViewportSize({ width: 320, height: 360 });
		await back.click();
		const row = dialog.getByRole("button", { name: "桌面应用" });
		await expect(row).toBeFocused();
		await row.click();
		await expect(toggle).toBeChecked({ checked: !checked });
		await dialog.getByRole("button", { name: "关闭面板" }).click();
		await page.getByRole("button", { name: "放弃并关闭" }).click();
		await expect(dialog).toHaveCount(0);
	} finally { channel.close(); }
});

test("窄屏和短窗的通用面板填满可见区域，长命令审批可滚动至详情和决定按钮", async ({ page }, info) => {
	if (info.project.name === "desktop") await page.setViewportSize({ width: 1200, height: 300 });
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		await page.getByRole("button", { name: "会话操作" }).press("Enter");
		await page.getByRole("menuitem", { name: "命令帮助" }).press("Enter");
		const help = page.getByRole("dialog", { name: "命令帮助" });
		await expectFullScreen(help);
		await page.keyboard.press("Escape");
		await expect(help).toHaveCount(0);
		await page.evaluate(() => document.documentElement.style.setProperty("--text-ui", "1.75rem"));
		const command = `cat ${"long-path/".repeat(80)}report.txt`;
		channel.accept({ type: "dialogs", value: [{ kind: "shellApproval", id: "approval", stage: { kind: "choose" }, title: "执行 Bash 命令", deadline: null,
			options: [{ label: "允许一次", value: "Allow once" }, { label: "拒绝", value: "Deny" }, { label: "拒绝并说明", value: "Deny with instruction" }],
			approval: { shell: "bash", command, cwd: "/project", environment: [], items: [{ kind: "command", action: "execute", target: command, reason: "确认读取" }] },
		}] });
		const approval = page.getByRole("dialog", { name: "执行 Bash 命令" });
		await expectFullScreen(approval);
		const details = approval.getByRole("figure", { name: "完整命令" });
		await details.scrollIntoViewIfNeeded();
		await expect(details).toBeInViewport();
		await approval.getByRole("button", { name: "拒绝", exact: true }).click({ trial: true });
		await approval.getByRole("button", { name: "允许一次" }).click({ trial: true });
	} finally { channel.close(); }
});
