import { configureModel } from "../../../helpers/model-fixture.ts";
import { moduleField } from "../../helpers/module-settings.ts";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import { settingsCategories } from "../../../../src/gui/frontend/app/settings/navigation.ts";
import { moduleGroups } from "../../../../src/gui/frontend/features/modules/module-fields.ts";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { version as reactVersion } from "react";
import { parse } from "jsonc-parser";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../helpers/fixture.ts";
import { selectSetting, selectSettingsCategory } from "../../helpers/settings-steps.ts";

const settings = (page: Page) => page.getByRole("dialog", { name: "设置", exact: true });
async function open(page: Page) {
	if ((page.viewportSize()?.width ?? 1200) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
}
async function expectRows(section: Locator, count: number) {
	const rows = section.locator(".preference-row");
	await expect(rows).toHaveCount(count);
	const labels = await rows.locator(".preference-label > label").evaluateAll((elements) => elements.map((element) => {
		const { color, fontSize } = getComputedStyle(element);
		return { left: element.getBoundingClientRect().left, color, fontSize };
	}));
	expect(labels).toHaveLength(count);
	for (const label of labels) expect(label).toEqual(labels[0]);
	const bounds = await rows.evaluateAll((elements) => elements.map((element) => {
		const { top, bottom, left, right } = element.getBoundingClientRect();
		return { top, bottom, left, right };
	}));
	for (let index = 1; index < bounds.length; index++) {
		const previous = bounds[index - 1];
		const current = bounds[index];
		if (!previous || !current) throw new Error("缺少设置行");
		expect(current.top).toBeGreaterThanOrEqual(previous.bottom - 1);
		expect(Math.abs(current.left - previous.left)).toBeLessThan(1);
		expect(Math.abs(current.right - previous.right)).toBeLessThan(1);
	}
}

test("关于 opi 展示构建信息和实际打包的依赖版本", async ({ gui: { page } }) => {
	await open(page);
	await selectSettingsCategory(page, "关于 opi");
	const panel = settings(page).getByRole("tabpanel", { name: "关于 opi" });
	await expect(panel.getByRole("heading", { name: "opi", exact: true })).toBeVisible();
	await expect(panel.getByText(/^版本\s*\d/)).toHaveCount(0);
	const commit = panel.getByText("Commit ID", { exact: true }).locator("+ dd");
	await expect(commit).toBeVisible();
	await expect(commit).toHaveText(/^(?:[a-f0-9]{40}|未知)$/);
	await expect(panel.locator("time")).toHaveText(/\d{4}年\d+月\d+日 \d{2}:\d{2}:\d{2}/);
	const sdk = panel.getByRole("region", { name: "Pi SDK" });
	await expect(sdk.getByText("@earendil-works/pi-ai", { exact: true })).toBeVisible();
	await expect(sdk.getByText("@earendil-works/pi-agent-core", { exact: true })).toBeVisible();
	await panel.getByRole("button", { name: /其他依赖/ }).click();
	await expect(panel.getByText("@earendil-works/pi-ai", { exact: true })).toHaveCount(1);
	await expect(panel.getByText("@earendil-works/pi-coding-agent", { exact: true })).toHaveCount(0);
	const react = panel.getByRole("term").filter({ hasText: /^react$/ });
	await expect(react).toBeVisible();
	await expect(react.locator("+ dd")).toHaveText(reactVersion);
	expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("设置按章节分组、逐行排列，布尔项开关名称与行标题一致", async ({ gui: { page } }) => {
	await open(page);
	await expect(settings(page).getByRole("switch", { name: "磨砂材质", exact: true })).toBeVisible();
	await expectRows(settings(page).getByRole("region", { name: "主题配色", exact: true }), 2);
	await expectRows(settings(page).getByRole("region", { name: "字体排版", exact: true }), 5);
	await expectRows(settings(page).getByRole("region", { name: "界面材质", exact: true }), 2);
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme });
		await settings(page).getByRole("heading", { name: "界面外观", exact: true }).scrollIntoViewIfNeeded();
		await settings(page).screenshot({ path: test.info().outputPath(`settings-${colorScheme}.png`), animations: "disabled" });
	}
	for (const { id, label: category } of settingsCategories) {
		if (["models", "agents", "ssh", "storage", "about"].includes(id)) continue;
		await selectSettingsCategory(page, category);
		const content = settings(page).getByRole("tabpanel", { name: category, exact: true });
		await expect(content.getByRole("switch").first()).toBeAttached();
		if (id === "notices") {
			const reminders = moduleGroups.notices.find(group => group.fields.some(field => field.path === "approval.enabled"));
			if (!reminders) throw new Error("缺少会话提醒设置");
			await expectRows(content.getByRole("region", { name: reminders.title }), reminders.fields.length);
		}
		await expect(content.getByRole("checkbox", { includeHidden: true })).toHaveCount(0);
		const switches = await content.locator('.preference-row [role="switch"]').evaluateAll(controls => controls.map(control => ({
			name: control.getAttribute("aria-label"),
			title: control.closest(".preference-row")?.querySelector(".preference-label > label")?.textContent,
		})));
		for (const { name, title } of switches) expect(name).toBe(title);
		expect(await content.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
	}
});

test.describe("压缩模型配置", () => {
	test.beforeEach(async ({ workspace: { agentDir } }) => {
		await configureModel(agentDir, "http://127.0.0.1:1/v1", "local", { reasoning: false });
		await writeFile(path.join(agentDir, "configs/session.jsonc"), '{"compaction":{"enabled":false,"model":"local/removed","thinking_level":"high"}}');
	});

	test("重置已失效的压缩模型并保存当前模型支持的思考等级", async ({ gui: { page }, workspace: { agentDir } }) => {
		await open(page);
		await selectSettingsCategory(page, "对话交互");
		const panel = settings(page);
		const thinking = panel.getByRole("combobox", { name: "压缩思考等级" });
		await expect(thinking).toBeDisabled();
		await panel.getByRole("button", { name: "重置压缩模型" }).click();
		await expect(thinking).toHaveText("high（当前按 off 执行）");
		await selectSetting(page, "压缩思考等级", "off");
		await panel.getByRole("button", { name: "保存", exact: true }).click();
		await expect(panel.getByRole("status", { name: "已保存", exact: true })).toBeVisible();
		const saved = parse(await readFile(path.join(agentDir, "configs/session.jsonc"), "utf8"));
		expect(saved.compaction).toEqual({ enabled: false, thinking_level: "off" });
	});
});

test("开关支持键盘、禁用联动、放弃草稿和跨分类保存", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "gui.jsonc");
	const defaults = readGuiDefaults();
	await writeFile(file, "{}\n");
	await writeFile(path.join(agentDir, "configs", "notices.jsonc"), JSON.stringify({ approval: { enabled: true }, completed: { enabled: true } }));
	await writeFile(path.join(agentDir, "configs", "web-tools.jsonc"), JSON.stringify({ network: { proxy: { enabled: false } } }));
	await open(page);
	const panel = settings(page);
	const material = panel.getByRole("switch", { name: "磨砂材质", exact: true });
	await expect(material).toBeChecked({ checked: defaults.materials.enabled });
	await material.press("Space");
	await expect(material).toBeChecked({ checked: !defaults.materials.enabled });
	await expect(panel.getByRole("switch", { name: "桌面背景透明", exact: true })).toBeEnabled({ enabled: !defaults.materials.enabled });
	await panel.getByRole("button", { name: "放弃", exact: true }).click();
	await expect(material).toBeChecked({ checked: defaults.materials.enabled });
	await expect(panel.getByRole("switch", { name: "桌面背景透明", exact: true })).toBeEnabled({ enabled: defaults.materials.enabled });

	await selectSettingsCategory(page, "消息通知");
	const approval = panel.getByRole("switch", { name: moduleField("notices", "approval.enabled").title, exact: true });
	const silent = panel.getByRole("switch", { name: moduleField("notices", "approval.silent").title, exact: true });
	await expect(silent).toBeEnabled();
	await approval.uncheck();
	await expect(silent).toBeDisabled();
	await expect(panel.getByRole("switch", { name: moduleField("notices", "completed.silent").title, exact: true })).toBeEnabled();
	await approval.check();
	await expect(silent).toBeEnabled();

	await selectSettingsCategory(page, "桌面应用");
	const web = panel.getByRole("switch", { name: "Web 访问", exact: true });
	await expect(web).toBeChecked({ checked: defaults.desktop_web.enabled });
	await expect(panel.getByRole("textbox", { name: "监听地址", exact: true })).toBeEnabled({ enabled: defaults.desktop_web.enabled });
	await web.press("Space");
	await expect(panel.getByRole("textbox", { name: "监听地址", exact: true })).toBeEnabled({ enabled: !defaults.desktop_web.enabled });

	await selectSettingsCategory(page, "网络访问");
	const proxy = panel.getByRole("switch", { name: moduleField("webTools", "network.proxy.enabled").title, exact: true });
	const save = panel.getByRole("button", { name: "保存", exact: true });
	await proxy.check();
	await expect(panel.getByText(/至少填写一个代理地址/)).toBeVisible();
	await expect(save).toBeDisabled();
	const endpoint = panel.getByRole("textbox", { name: moduleField("webTools", "network.proxy.http_proxy").title, exact: true });
	await endpoint.fill("http://127.0.0.1:7890");
	await expect(save).toBeEnabled();
	await selectSettingsCategory(page, "对话交互");
	const resize = panel.getByRole("switch", { name: "自动缩放图片", exact: true });
	const original = await resize.isChecked();
	await resize.press("Space");
	await expect(resize).toBeChecked({ checked: !original });
	expect(parse(await readFile(file, "utf8"))).toEqual({});
	await save.click();
	await expect(panel.locator(".settings-actions").getByRole("status")).toHaveAccessibleName("已保存");
	await expect(save).toBeDisabled();
	expect(parse(await readFile(file, "utf8"))).toMatchObject({ desktop_web: { enabled: !defaults.desktop_web.enabled } });

	await page.reload();
	await open(page);
	await selectSettingsCategory(page, "桌面应用");
	await expect(web).toBeChecked({ checked: !defaults.desktop_web.enabled });
	await selectSettingsCategory(page, "网络访问");
	await expect(proxy).toBeChecked();
	await selectSettingsCategory(page, "对话交互");
	await expect(resize).toBeChecked({ checked: !original });
});

test("设置模块加载、跨分类保存、布局与刷新恢复", async ({ gui: { page }, workspace: { agentDir } }) => {
	const defaults = readGuiDefaults();
	const initial = { theme: "light", send_shortcut: "mod-enter", materials: { enabled: true } };
	await writeFile(path.join(agentDir, "configs", "gui.jsonc"), JSON.stringify(initial));
	await page.reload();
	await page.emulateMedia({ colorScheme: "light" });
	if ((page.viewportSize()?.width ?? 1200) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "设置", exact: true });
	await expect(settings).toBeVisible();
	const dark = settings.getByRole("radiogroup", { name: "主题", exact: true }).getByRole("radio", { name: "深色", exact: true });
	await dark.click();
	await expect(dark).toBeChecked();
	await selectSettingsCategory(page, "对话交互");
	await selectSetting(page, "发送快捷键", "Enter");
	for (const category of ["模型服务", "工具调用", "文件处理", "网络访问", "子代理", "权限审批", "服务集成", "存储管理", "界面外观"]) {
		await selectSettingsCategory(page, category);
		await expect(settings.getByRole("tabpanel", { name: category, exact: true })).toBeVisible();
	}
	await expect(dark).toBeChecked();
	await settings.getByRole("button", { name: "分区调整", exact: true }).click();
	const dark_opacity = defaults.materials.canvas.dark_opacity === 82 ? 83 : 82;
	const blur = defaults.materials.canvas.blur === 28 ? 29 : 28;
	await settings.getByRole("spinbutton", { name: "内容画布不透明度", exact: true }).fill(String(dark_opacity));
	await settings.getByRole("spinbutton", { name: "内容画布模糊", exact: true }).fill(String(blur));
	const bounds = await settings.boundingBox();
	expect(bounds).not.toBeNull();
	if (bounds) {
		expect(bounds.x).toBeGreaterThanOrEqual(0);
		expect(bounds.y).toBeGreaterThanOrEqual(0);
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 1200);
		expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize()?.height ?? 820);
	}
	const save = settings.getByRole("button", { name: "保存", exact: true });
	await save.click();
	await expect(settings.getByRole("status", { name: "已保存", exact: true })).toBeVisible();
	await expect(save).toBeDisabled();
	const stored = parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"));
	expect(stored).toEqual({
		...(defaults.theme === "dark" ? {} : { theme: "dark" }),
		...(defaults.send_shortcut === "enter" ? {} : { send_shortcut: "enter" }),
		materials: { enabled: true, canvas: { dark_opacity, blur } },
	});
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await expect(page.locator(".conversation-canvas")).toHaveCSS("backdrop-filter", new RegExp(`blur\\(${blur}px\\)`));
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("/skill");
	await editor.press("Enter");
	await expect(page.locator(".notices")).toContainText("Disclosed skills:");
});
