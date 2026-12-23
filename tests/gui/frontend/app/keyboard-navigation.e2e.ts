import { test, expect, type Page } from "@playwright/test";
import { assistant } from "../../../helpers/transcript-fixtures.ts";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

async function replayDesktop(page: Page, snapshot: ReturnType<typeof sessionSnapshot>) {
	const channel = await replayTranscript(page, snapshot);
	await page.evaluate(() => {
		Object.defineProperty(window, "opi", { value: {
			onCommand: () => () => {}, markRead() {},
			setAppearance: async () => ({ transparencySupported: false, dark: false }),
		} });
	});
	return channel;
}

function codeConversation() {
	const snapshot = sessionSnapshot();
	snapshot.entries = [
		{ type: "message", id: "a", parentId: null, timestamp: new Date(1).toISOString(), label: undefined,
			messages: [{ role: "user", content: "显示代码", timestamp: 1 }] },
		{ type: "message", id: "b", parentId: "a", timestamp: new Date(2).toISOString(), label: undefined,
			messages: [assistant([{ type: "text", text: "```ts\nconst value = 1;\n```" }], "stop")] },
	];
	snapshot.leafId = "b";
	snapshot.contextEntryIds = ["a", "b"];
	return snapshot;
}

test("时间线按消息导航，进入代码块操作后可返回原消息并跳过其他操作", async ({ page }, info) => {
	if (info.project.name === "phone") await page.setViewportSize({ width: 390, height: 360 });
	const channel = await replayTranscript(page, codeConversation());
	try {
		const rows = page.locator(".transcript-row");
		const copy = rows.last().getByRole("button", { name: /^复制/ }).first();
		await expect(copy).toBeVisible();
		await page.getByRole("button", { name: "会话操作", exact: true }).press("ArrowRight");
		await expect(page.getByRole("button", { name: /^(展开|收起)会话信息$/ })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(rows.last()).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(rows.first()).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(copy).toBeFocused();
		await expect(copy).toHaveCSS("outline-style", "solid");
		expect(await copy.evaluate(element => parseFloat(getComputedStyle(element).outlineOffset))).toBeGreaterThanOrEqual(0);
		await page.keyboard.press("Tab");
		const code = rows.last().locator("pre");
		await expect(code).toBeFocused();
		await expect(code).toHaveCSS("outline-style", "solid");
		expect(await code.evaluate(element => {
			const { outlineOffset, outlineWidth } = getComputedStyle(element);
			return parseFloat(outlineOffset) + parseFloat(outlineWidth);
		})).toBeLessThanOrEqual(0);
		await expect(code).toHaveCSS("border-top-left-radius", "0px");
		await expect(code).not.toHaveCSS("border-bottom-left-radius", "0px");
		await page.keyboard.press("Escape");
		await expect(rows.last()).toBeFocused();
		await page.keyboard.press("ArrowUp");
		// 窄屏滚到首条消息会在时间线后插入新的 Tab 停靠点。
		if (info.project.name === "phone") await expect(page.getByRole("button", { name: "回到最新", exact: true })).toBeVisible();
		await page.keyboard.press("Tab");
		await expect(page.locator(".transcript :focus")).toHaveCount(0);
		await page.keyboard.press("Shift+Tab");
		await expect(rows.first()).toBeFocused();
	} finally { channel.close(); }
});

test("从会话树定位后可以直接逐条浏览，F6 恢复上次浏览的消息", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const channel = await replayDesktop(page, codeConversation());
	try {
		const rows = page.locator(".transcript-row");
		await page.getByRole("button", { name: "定位消息 a" }).press("Enter");
		await expect(rows.first()).toBeFocused();
		await page.keyboard.press("End");
		await expect(rows.last()).toBeFocused();
		await page.keyboard.press("Home");
		await expect(rows.first()).toBeFocused();
		await page.keyboard.press("F6");
		await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeFocused();
		await page.keyboard.press("Shift+F6");
		await expect(rows.first()).toBeFocused();
	} finally { channel.close(); }
});

test("仅有隐藏消息时 Tab 不在空时间线停留，F6 仍能进入对话标题", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const snapshot = sessionSnapshot();
	snapshot.entries = [{ type: "custom_message", id: "internal", parentId: null, timestamp: new Date(1).toISOString(), label: undefined,
		messages: [{ role: "custom", view: "raw", customType: "internal", content: "hidden", display: false, timestamp: 1 }] }];
	snapshot.leafId = "internal";
	snapshot.contextEntryIds = ["internal"];
	const channel = await replayDesktop(page, snapshot);
	try {
		const actions = page.getByRole("button", { name: "会话操作", exact: true });
		await expect(actions).toBeEnabled();
		await actions.press("Tab");
		await expect(page.locator(".transcript :focus")).toHaveCount(0);
		await page.getByRole("textbox", { name: "搜索会话" }).press("F6");
		await expect(page.locator(".topbar .session-name")).toBeFocused();
	} finally { channel.close(); }
});

test("欢迎页操作不可用时 F6 跳过隐藏的移动菜单，聚焦会话标题", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const channel = await replayDesktop(page, { ...sessionSnapshot(), canSubmit: false });
	try {
		await expect(page.locator(".welcome button")).toBeDisabled();
		await page.getByRole("textbox", { name: "搜索会话" }).press("F6");
		await expect(page.locator(".topbar .session-name")).toBeFocused();
	} finally { channel.close(); }
});

test("从菜单打开面板，关闭后返回对应的菜单按钮", async ({ page }) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const actions = page.getByRole("button", { name: "会话操作", exact: true });
		await expect(actions).toBeEnabled();
		await actions.press("Enter");
		await page.getByRole("menuitem", { name: "命令帮助" }).press("Enter");
		await expect(page.getByRole("dialog", { name: "命令帮助" })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(actions).toBeFocused();
		const model = page.getByRole("combobox", { name: "模型", exact: true });
		await model.press("Enter");
		await page.getByRole("option", { name: "管理模型" }).press("Enter");
		await expect(page.getByRole("dialog", { name: "模型" })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(model).toBeFocused();
	} finally { channel.close(); }
});

test("字号放大后，键盘仍能看到换行的模型参数及完整焦点环", async ({ page }) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("草稿");
		await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
		await editor.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("ArrowRight");
		const thinking = page.getByRole("combobox", { name: "思考级别" });
		await expect(thinking).toBeFocused();
		await expect(thinking).toBeInViewport({ ratio: 1 });
		await expect.poll(() => thinking.evaluate(element => {
			const card = element.closest(".composer-card")?.getBoundingClientRect();
			const box = element.getBoundingClientRect();
			const { outlineOffset, outlineWidth } = getComputedStyle(element);
			const ring = parseFloat(outlineOffset) + parseFloat(outlineWidth);
			return card && box.top - ring >= card.top && box.bottom + ring <= card.bottom;
		})).toBe(true);
	} finally { channel.close(); }
});

test("侧栏工具按排列方向移动，Tab 离开工具组", async ({ page }, info) => {
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const compact = info.project.name === "desktop";
		await page.getByRole("button", { name: compact ? "收起侧栏" : "菜单", exact: true }).click();
		const toolbar = page.getByRole("toolbar", { name: "侧栏工具" });
		const settings = toolbar.getByRole("button", { name: "设置", exact: true });
		const auth = toolbar.getByRole("button", { name: "认证", exact: true });
		const next = compact ? "ArrowDown" : "ArrowRight";
		await settings.press(next);
		await expect(auth).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(toolbar.locator(":focus")).toHaveCount(0);
		await page.keyboard.press("Shift+Tab");
		await expect(auth).toBeFocused();
		await page.keyboard.press(compact ? "ArrowUp" : "ArrowLeft");
		await expect(settings).toBeFocused();
		await page.keyboard.press(next);
		await expect(auth).toBeFocused();
		await expect(auth).toHaveCSS("outline-style", "solid");
		await expect(auth).not.toHaveCSS("outline-color", "rgba(0, 0, 0, 0)");
	} finally { channel.close(); }
});

test("桌面区域切换跳过已收起面板，关闭设置后回到原按钮", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const channel = await replayDesktop(page, sessionSnapshot());
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("草稿");
		await page.keyboard.press("F6");
		await expect(page.getByRole("tab", { selected: true })).toBeFocused();
		await page.getByRole("button", { name: "收起会话信息" }).click();
		await editor.press("F6");
		await expect(page.getByRole("textbox", { name: "搜索会话" })).toBeFocused();
		await page.keyboard.press("F6");
		await expect(page.locator(".welcome button")).toBeFocused();
		await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
		await editor.press("F6");
		await expect(page.getByRole("button", { name: "展开侧栏", exact: true })).toBeFocused();
		await page.keyboard.press("Shift+F6");
		await expect(editor).toBeFocused();
		const settings = page.getByRole("button", { name: "设置", exact: true });
		await settings.press("Enter");
		await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(settings).toBeFocused();
		await expect(editor).toHaveValue("草稿");
	} finally { channel.close(); }
});

test("Tab 进入和离开命令候选，只有在列表内才用上下键选择", async ({ page }, info) => {
	const channel = await replayTranscript(page, { ...sessionSnapshot(), commands: [
		{ name: "note", description: "记录" }, { name: "new", description: "新建" },
	] });
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("/n");
		const note = page.getByRole("button", { name: /^\/note / });
		const create = page.getByRole("button", { name: /^\/new / });
		await expect(note).toBeVisible();
		await expect(editor).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(editor).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(editor).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(note).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(create).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(note).toBeFocused();
		await page.keyboard.press("Tab");
		const attachment = page.getByRole("button", { name: "附件", exact: true });
		const tools = page.getByRole("button", { name: /^工具：/ });
		const phone = info.project.name === "phone";
		await expect(attachment).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(tools).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.getByRole("combobox", { name: "模型", exact: true })).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.getByRole("combobox", { name: "思考级别" })).toBeFocused();
		if (phone) {
			await page.keyboard.press("Tab");
			const more = page.getByRole("button", { name: "更多消息工具", exact: true });
			await expect(more).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(page.getByRole("button", { name: /^当前：Steering/ })).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(more).toBeFocused();
		}
		await expect(editor).toHaveValue("/n");
	} finally { channel.close(); }
});
