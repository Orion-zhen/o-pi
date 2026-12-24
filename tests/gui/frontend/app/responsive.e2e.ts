import { test, expect } from "../../helpers/fixture.ts";
import { replayTranscript, scrollSnapshot } from "../../helpers/transcript-live-fixture.ts";
import { modelFixture, sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { openComposerTools } from "../features/chat/composer/composer-steps.ts";

for (const scale of ["root", "ui"] as const) test(`会话菜单在窄屏和短窗口下适应 ${scale} 大字号`, async ({ page }) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		for (const viewport of [{ width: 320, height: 480 }, { width: 1200, height: 300 }]) {
			await page.setViewportSize(viewport);
			await page.getByRole("button", { name: "会话操作", exact: true }).click();
			await page.evaluate((scale) => {
				if (scale === "root") document.documentElement.style.fontSize = "200%";
				else document.documentElement.style.setProperty("--text-ui", "1.75rem");
			}, scale);
			const menu = page.getByRole("menu");
			await expect.poll(() => menu.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
					&& element.scrollWidth <= element.clientWidth;
			})).toBe(true);
			await menu.getByRole("menuitem", { name: "导出 HTML", exact: true }).scrollIntoViewIfNeeded();
			await menu.getByRole("menuitem", { name: "导出 HTML", exact: true }).click({ trial: true });
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			await page.evaluate(() => {
				document.documentElement.style.fontSize = "";
				document.documentElement.style.removeProperty("--text-ui");
			});
		}
	} finally { channel.close(); }
});

test("三栏、双栏、单栏连续切换，信息页不压缩聊天或覆盖用户栏宽", async ({ gui: { page } }, info) => {
	test.skip(info.project.name !== "desktop");
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	const inspector = page.getByRole("complementary", { name: "会话信息" });
	const menu = page.getByRole("button", { name: "菜单", exact: true });
	const open = page.getByRole("button", { name: "展开会话信息" });
	await page.getByRole("separator", { name: "调整左侧栏宽度" }).press("ArrowRight");
	await page.getByRole("separator", { name: "调整右侧栏宽度" }).press("ArrowLeft");
	const widths = () => page.locator(".sidebar, .session-sidebar").evaluateAll(panes => panes.map(pane => pane.clientWidth));
	const saved = await widths();
	await editor.fill("跨布局草稿");
	await page.setViewportSize({ width: 900, height: 640 });
	await expect(open).toBeVisible();
	await expect(editor).toBeFocused();
	const search = page.getByRole("textbox", { name: "搜索会话" });
	await search.fill("搜索草稿");
	await page.setViewportSize({ width: 900, height: 450 });
	await expect(search).toBeFocused();
	await expect(search).toHaveValue("搜索草稿");
	for (const viewport of [{ width: 900, height: 450 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
		await page.setViewportSize(viewport);
		await expect(menu).toBeVisible({ visible: viewport.width !== 900 });
		const main = page.locator(".main-panel");
		await expect.poll(() => main.evaluate(element => element.clientHeight)).toBe(viewport.height);
		await open.press("Enter");
		await expect(inspector).toBeInViewport({ ratio: 1 });
		await expect(editor).toHaveCount(0);
		expect(await main.evaluate(element => element.clientHeight)).toBe(viewport.height);
		expect(await inspector.evaluate(element => element.clientHeight)).toBe(viewport.height);
		await page.keyboard.press("Escape");
		await expect(open).toBeFocused();
	}
	await page.setViewportSize({ width: 1200, height: 820 });
	await expect(inspector).toBeVisible();
	await expect.poll(widths).toEqual(saved);
	await expect(editor).toHaveValue("跨布局草稿");
	await expect(search).toHaveValue("搜索草稿");
	await page.getByRole("button", { name: "收起会话信息" }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(menu).toBeVisible();
	await page.setViewportSize({ width: 1200, height: 820 });
	await expect(search).toBeVisible();
	await expect(open).toBeVisible();
});

test.describe("触摸与键鼠混合输入", () => {
	test.use({ hasTouch: true, isMobile: true });
	test("窄屏消息操作可直接触及，放大字号后仍可编辑标签", async ({ page }, info) => {
		test.skip(info.project.name !== "phone");
		await page.setViewportSize({ width: 320, height: 740 });
		const model = modelFixture();
		const channel = await replayTranscript(page, { ...scrollSnapshot(1), model, models: [model] });
		try {
			const reply = page.getByRole("article", { name: "消息 2", exact: true });
			const actions = reply.getByRole("button");
			await expect(actions).toHaveCount(6);
			await expect.poll(() => actions.evaluateAll(buttons => buttons.every(button => {
				const box = button.getBoundingClientRect();
				return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
			}))).toBe(true);
			await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
			await reply.getByRole("button", { name: "编辑标签" }).tap();
			await reply.getByRole("textbox", { name: "分支标签" }).fill("复查");
			await reply.getByRole("button", { name: "取消编辑" }).tap();
			await expect(reply.getByRole("button", { name: "复制", exact: true })).toBeVisible();
		} finally { channel.close(); }
	});

	test("收起屏幕键盘再用鼠标和键盘切换操作，不丢失草稿和输入焦点", async ({ page }, info) => {
		test.skip(info.project.name !== "phone");
		const channel = await replayTranscript(page, sessionSnapshot());
		try {
			const editor = page.getByRole("textbox", { name: "消息", exact: true });
			await editor.tap();
			await page.keyboard.insertText("保留草稿");
			for (const height of [320, 844]) {
				await page.setViewportSize({ width: 390, height });
				await expect(editor).toBeFocused();
				await expect(editor).toBeInViewport({ ratio: 1 });
				await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport({ ratio: 1 });
			}
			const menu = page.getByRole("button", { name: "菜单", exact: true });
			await menu.tap();
			await page.getByRole("button", { name: "关闭菜单" }).click();
			await expect(menu).toBeFocused();
			await page.keyboard.press("Tab");
			await expect(page.locator(".topbar :focus-visible")).toHaveCount(1);
			await expect(editor).toHaveValue("保留草稿");
		} finally { channel.close(); }
	});
});

test("搜索输入与清空按钮在窄容器中各占空间，清空后恢复输入焦点", async ({ page }) => {
	const snapshot = sessionSnapshot();
	snapshot.inputHistory = ["长输入历史".repeat(40), "其他记录"];
	const channel = await replayTranscript(page, snapshot);
	try {
		await openComposerTools(page);
		await page.getByRole("button", { name: "输入历史", exact: true }).click();
		const input = page.getByRole("textbox", { name: "搜索输入历史", exact: true });
		await input.fill("长输入历史");
		await expect(page.getByRole("menuitem")).toHaveCount(1);
		await input.evaluate((element) => {
			const container = element.parentElement;
			if (!container) throw new Error("缺少搜索容器");
			container.style.maxInlineSize = "200px";
			document.documentElement.style.setProperty("--text-ui", "1.75rem");
		});
		const clear = page.getByRole("button", { name: "清空输入", exact: true });
		await expect.poll(() => input.evaluate((element) => {
			const container = element.parentElement;
			const button = container?.querySelector("button");
			if (!container || !button) throw new Error("缺少清空按钮");
			return element.getBoundingClientRect().right <= button.getBoundingClientRect().left
				&& container.scrollWidth <= container.clientWidth;
		})).toBe(true);
		await clear.click();
		await expect(input).toHaveValue("");
		await expect(input).toBeFocused();
		await expect(clear).toHaveCount(0);
		await expect(page.getByRole("menuitem")).toHaveCount(2);
		await expect(page.getByRole("menuitem", { name: "其他记录", exact: true })).toBeVisible();
	} finally { channel.close(); }
});

test("输入对话框在大字号和短窗口下保留自然按钮宽度及可达操作", async ({ page }) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		await page.setViewportSize({ width: 390, height: 300 });
		channel.accept({ type: "dialogs", value: [{ id: "layout-input", kind: "input", title: "需要确认的长标题".repeat(8), placeholder: "输入备注", deadline: null }] });
		const dialog = page.getByRole("dialog");
		const input = dialog.getByRole("textbox", { name: "输入内容", exact: true });
		await input.fill("布局验证");
		await page.evaluate(() => document.documentElement.style.setProperty("--text-ui", "1.75rem"));
		const submit = dialog.getByRole("button", { name: "提交", exact: true });
		await submit.scrollIntoViewIfNeeded();
		await expect.poll(() => submit.evaluate((element) => {
			const text = document.createRange();
			text.selectNodeContents(element);
			const style = getComputedStyle(element);
			return element.getBoundingClientRect().width + 1 >= text.getBoundingClientRect().width
				+ parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
				+ parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
		})).toBe(true);
		expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
		await dialog.getByRole("button", { name: "取消", exact: true }).click({ trial: true });
		const sent = page.waitForRequest((request) => request.url().endsWith("/api/action") && request.postData()?.includes('"action":"dialog"') === true);
		await submit.click();
		expect((await sent).postData()).toContain('"value":"布局验证"');
	} finally { channel.close(); }
});
