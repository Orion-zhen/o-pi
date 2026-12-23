import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import type { Page } from "@playwright/test";
import { test, expect } from "../../../helpers/fixture.ts";
import { openSettings, selectSettingsCategory, settingsDialog as settings } from "../../../helpers/settings-steps.ts";
import { readGuiDefaults } from "../../../../../src/host/config/preferences.ts";

const { materials: defaults, theme, theme_color } = readGuiDefaults();
const draftOpacity = defaults.sidebar.opacity === 20 ? 21 : 20;
const initial = { theme: "system", materials: { enabled: true } };
const alpha = (opacity: number) => new RegExp(`[/,] ${String(opacity / 100).replace(".", "\\.")}\\)$`);
const field = (page: Page, region: string, parameter = "不透明度") => settings(page).getByRole("spinbutton", { name: `${region}${parameter}`, exact: true });
const sidebarSurface = (page: Page) => page.locator(".sidebar, .material-preview-sidebar, .mobile-sidebar").first();
async function revealSidebar(page: Page) {
	const menu = page.getByRole("button", { name: "菜单", exact: true });
	await page.locator(".sidebar").or(menu).waitFor();
	if (await menu.isVisible()) await menu.click();
}
async function openMaterials(page: Page) {
	await openSettings(page, "界面外观");
	await settings(page).getByRole("button", { name: "分区调整", exact: true }).click();
}
async function previewTheme(page: Page, name: string) {
	const radio = settings(page).getByRole("radiogroup", { name: "主题", exact: true }).getByRole("radio", { name, exact: true });
	await radio.click();
	await expect(radio).toBeChecked();
}
async function save(page: Page) {
	const button = settings(page).getByRole("button", { name: "保存", exact: true });
	await button.click();
	await expect(settings(page).getByRole("status", { name: "已保存", exact: true })).toBeVisible();
	await expect(button).toBeDisabled();
}

test.describe("页面材质", () => {
	test.beforeEach(async ({ workspace: { agentDir } }) => {
		await writeFile(path.join(agentDir, "configs", "gui.jsonc"), JSON.stringify(initial));
	});
	test.beforeEach(async ({ gui: { page } }) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openMaterials(page);
	});

	test("分区实时预览，切换分类保留草稿，放弃和关闭恢复已保存材质", async ({ gui: { page }, workspace: { agentDir } }, info) => {
		const opacity = field(page, "左侧栏");
		const slider = settings(page).getByRole("slider", { name: "左侧栏不透明度滑块" });
		if (info.project.name === "desktop") {
			await slider.press("Home");
			await slider.press("ArrowRight");
			await expect(opacity).toHaveValue("0.1");
		} else await expect(slider).toBeHidden();
		await opacity.fill("55");
		if (info.project.name === "desktop") await expect(slider).toHaveValue("55");
		await expect(settings(page).getByRole("img", { name: "界面材质预览：左侧栏", exact: true })).toBeVisible();
		await field(page, "左侧栏", "模糊").fill("18");
		await field(page, "左侧栏", "饱和度").fill("140");
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(55));
		await expect(sidebarSurface(page)).toHaveCSS("backdrop-filter", "blur(18px) saturate(1.4)");
		await opacity.fill("");
		await opacity.press("Enter");
		await expect(opacity).toHaveValue("55");
		await field(page, "菜单与浮层", "模糊").fill("30");
		await expect(settings(page).locator(".material-preview-floating")).toHaveCSS("backdrop-filter", `blur(30px) saturate(${defaults.floating.saturation / 100})`);
		await expect(sidebarSurface(page)).toHaveCSS("backdrop-filter", "blur(18px) saturate(1.4)");
		await field(page, "弹窗").fill("35");
		await expect(settings(page)).toHaveCSS("background-color", alpha(35));
		expect(parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"))).toEqual(initial);
		await selectSettingsCategory(page, "对话交互");
		await settings(page).getByRole("radiogroup", { name: "发送快捷键", exact: true }).scrollIntoViewIfNeeded();
		await expect(opacity).toBeHidden();
		await selectSettingsCategory(page, "界面外观");
		await opacity.scrollIntoViewIfNeeded();
		await expect(opacity).toHaveValue("55");
		await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(defaults.sidebar.opacity));
		await expect(opacity).toHaveValue(String(defaults.sidebar.opacity));
		await opacity.fill(String(draftOpacity));
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(draftOpacity));
		await settings(page).getByRole("button", { name: "关闭面板", exact: true }).click();
		await page.getByRole("button", { name: "放弃并关闭", exact: true }).click();
		await expect(settings(page)).toHaveCount(0);
		await revealSidebar(page);
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(defaults.sidebar.opacity));
	});

	test("保存区域参数，重新加载后继续生效", async ({ gui: { page }, workspace: { agentDir } }) => {
		const canvas = {
			opacity: defaults.canvas.opacity === 82 ? 83 : 82,
			blur: defaults.canvas.blur === 28 ? 29 : 28,
			saturation: defaults.canvas.saturation === 95 ? 96 : 95,
		};
		const inspector = { opacity: defaults.inspector.opacity === 78 ? 79 : 78 };
		await field(page, "内容画布").fill(String(canvas.opacity));
		await field(page, "内容画布", "模糊").fill(String(canvas.blur));
		await field(page, "内容画布", "饱和度").fill(String(canvas.saturation));
		await field(page, "会话信息栏").fill(String(inspector.opacity));
		await save(page);
		expect(parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"))).toEqual({
			...initial, materials: { ...initial.materials, canvas, inspector },
		});
		await page.reload();
		await expect(page.locator(".conversation-canvas")).toHaveCSS("background-color", alpha(canvas.opacity));
		await expect(page.locator(".conversation-canvas")).toHaveCSS("backdrop-filter", `blur(${canvas.blur}px) saturate(${canvas.saturation / 100})`);
		await expect(page.locator(".session-sidebar")).toHaveCSS("background-color", alpha(inspector.opacity));
		await expect(page.locator(".app")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	});

	test("外部配置刷新不覆盖材质草稿，放弃后采用最新配置", async ({ gui: { page }, workspace: { agentDir } }) => {
		await field(page, "左侧栏").fill(String(draftOpacity));
		const primary = await page.evaluate(() => document.documentElement.style.getPropertyValue("--primary"));
		await writeFile(path.join(agentDir, "configs", "gui.jsonc"), JSON.stringify({
			...initial, theme_color: theme_color.toUpperCase() === "#AF52DE" ? "#FF9500" : "#AF52DE",
			materials: { ...initial.materials, sidebar: { opacity: 65 } },
		}));
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--primary"))).not.toBe(primary);
		await expect(field(page, "左侧栏")).toHaveValue(String(draftOpacity));
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(draftOpacity));
		await settings(page).getByRole("button", { name: "放弃", exact: true }).click();
		await expect(field(page, "左侧栏")).toHaveValue("65");
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(65));
	});

	test("外部配置无效时，已有草稿仍按预览主题编辑", async ({ gui: { page }, workspace: { agentDir } }) => {
		const file = path.join(agentDir, "configs", "gui.jsonc");
		await previewTheme(page, "深色");
		await expect(field(page, "左侧栏")).toHaveValue(String(defaults.sidebar.dark_opacity));
		await writeFile(file, '{"theme":"invalid"}');
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(page.getByRole("alert", { includeHidden: true }).filter({ hasText: "gui.jsonc" })).toBeAttached();
		await field(page, "左侧栏").fill("91");
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(91));
	});

	test("深浅色按预览主题独立编辑，跟随系统和区域重置不覆盖另一模式", async ({ gui: { page }, workspace: { agentDir } }) => {
		const opacity = field(page, "左侧栏");
		const dark = defaults.sidebar.dark_opacity === 91 ? 92 : 91;
		const light = defaults.sidebar.opacity === 67 ? 68 : 67;
		await expect(opacity).toHaveValue(String(defaults.sidebar.opacity));
		await previewTheme(page, "深色");
		await expect(opacity).toHaveValue(String(defaults.sidebar.dark_opacity));
		await save(page);
		await expect(opacity).toHaveValue(String(defaults.sidebar.dark_opacity));
		await opacity.fill(String(dark));
		await save(page);
		expect(parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"))).toEqual({
			...(theme === "dark" ? {} : { theme: "dark" }), materials: { ...initial.materials, sidebar: { dark_opacity: dark } },
		});
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(dark));
		await previewTheme(page, "跟随系统");
		await save(page);
		await expect(opacity).toHaveValue(String(defaults.sidebar.opacity));
		await opacity.fill(String(light));
		await page.emulateMedia({ colorScheme: "dark" });
		await expect(opacity).toHaveValue(String(dark));
		await field(page, "左侧栏", "模糊").fill("30");
		await settings(page).getByRole("button", { name: "重置左侧栏材质", exact: true }).click();
		await expect(opacity).toHaveValue(String(defaults.sidebar.dark_opacity));
		await expect(field(page, "左侧栏", "模糊")).toHaveValue(String(defaults.sidebar.blur));
		await page.emulateMedia({ colorScheme: "light" });
		await expect(opacity).toHaveValue(String(light));
		await save(page);
		expect(parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"))).toEqual({
			...(theme === "system" ? {} : { theme: "system" }), materials: { ...initial.materials, sidebar: { opacity: light } },
		});
	});

	test("关闭材质使用实色，恢复默认清除外观覆盖", async ({ gui: { page }, workspace: { agentDir } }) => {
		await field(page, "左侧栏").fill(defaults.sidebar.opacity === 55 ? "56" : "55");
		await settings(page).getByRole("switch", { name: "磨砂材质", exact: true }).click();
		await expect(field(page, "左侧栏")).toBeDisabled();
		await save(page);
		await page.reload();
		await revealSidebar(page);
		for (const selector of [".sidebar, .mobile-sidebar", ".conversation-canvas"]) {
			await expect(page.locator(selector)).toHaveCSS("backdrop-filter", "none");
			await expect(page.locator(selector)).not.toHaveCSS("background-color", /[/,] 0\./);
		}
		await openMaterials(page);
		await settings(page).getByRole("button", { name: "重置界面外观", exact: true }).click();
		const opacity = theme === "dark" ? defaults.sidebar.dark_opacity : defaults.sidebar.opacity;
		await expect(field(page, "左侧栏")).toHaveValue(String(opacity));
		await expect(field(page, "左侧栏")).toBeEnabled({ enabled: defaults.enabled });
		if (defaults.enabled) await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(opacity));
		await save(page);
		expect(parse(await readFile(path.join(agentDir, "configs", "gui.jsonc"), "utf8"))).toEqual({});
	});

	test("系统减少透明度与高对比度优先于材质配置", async ({ gui: { page } }) => {
		const cdp = await page.context().newCDPSession(page);
		try {
			for (const [name, value] of [["prefers-reduced-transparency", "reduce"], ["prefers-contrast", "more"], ["forced-colors", "active"]] as const) {
				await cdp.send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
				for (const selector of [".sidebar, .material-preview-sidebar", ".conversation-canvas", ".session-sidebar"]) {
					await expect(page.locator(selector).first()).toHaveCSS("backdrop-filter", "none");
					await expect(page.locator(selector).first()).not.toHaveCSS("background-color", /[/,] 0\./);
				}
				await expect(page.locator(".app")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
			}
			await cdp.send("Emulation.setEmulatedMedia", { features: [] });
		} finally { await cdp.detach(); }
		await page.emulateMedia({ colorScheme: "light" });
		await expect(sidebarSurface(page)).toHaveCSS("background-color", alpha(defaults.sidebar.opacity));
	});
});
