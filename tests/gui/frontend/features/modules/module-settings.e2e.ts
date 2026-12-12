import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import type { Page } from "@playwright/test";
import { test, expect } from "../../../helpers/fixture.ts";
import { selectSetting, selectSettingsCategory } from "../../../helpers/settings-steps.ts";

const settings = (page: Page) => page.getByRole("dialog", { name: "设置", exact: true });
async function open(page: Page, category: string) {
	if ((page.viewportSize()?.width ?? 1200) < 768) await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, category);
}
async function save(page: Page) {
	await settings(page).getByRole("button", { name: "保存", exact: true }).click();
	await expect(settings(page).locator(".settings-actions").getByRole("status")).toHaveAccessibleName("已保存");
}
async function expectOptions(page: Page, label: string, options: string[]) {
	const control = settings(page).getByRole("radiogroup", { name: label, exact: true });
	await expect(control.getByRole("radio")).toHaveCount(options.length);
	for (const option of options) await expect(control.getByRole("radio", { name: option, exact: true })).toBeVisible();
}

test("模块单选组采用 schema 选项，网页图片开启可保存、刷新和重置", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "web-tools.jsonc");
	await writeFile(file, "{}\n");
	await open(page, "网络访问");
	await expectOptions(page, "网页图片", ["按需", "开启", "关闭"]);
	await expect(settings(page).getByRole("switch", { name: "浏览器 Cookie" })).toBeVisible();
	await selectSetting(page, "网页图片", "开启");
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toEqual({ webfetch: { media: { mode: "on" } } });
	await selectSettingsCategory(page, "权限审批");
	for (const label of ["写入文件", "编辑文件", "读取网页", "执行 Shell"]) await expectOptions(page, label, ["允许", "询问", "拒绝"]);
	await selectSettingsCategory(page, "文件处理");
	await expectOptions(page, "最低诊断级别", ["错误", "警告", "信息", "提示"]);
	await selectSettingsCategory(page, "工具调用");
	await expectOptions(page, "Windows 默认终端", ["PowerShell", "Bash"]);

	await page.reload();
	await open(page, "网络访问");
	await expect(settings(page).getByRole("radiogroup", { name: "网页图片", exact: true }).getByRole("radio", { name: "开启", exact: true })).toBeChecked();
	await settings(page).getByRole("button", { name: "重置网页图片", exact: true }).click();
	await expect(settings(page).getByRole("radiogroup", { name: "网页图片", exact: true }).getByRole("radio", { name: "按需", exact: true })).toBeChecked();
	await save(page);
	expect(parse(await readFile(file, "utf8"))).not.toHaveProperty("webfetch.media.mode");
});

test("代码智能直接展示排除路径和请求超时，保存小数秒", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "lsp.jsonc");
	await writeFile(file, "{}\n");
	await open(page, "文件处理");
	const section = settings(page).getByRole("region", { name: "代码智能", exact: true });
	await expect(section.getByText("高级选项")).toHaveCount(0);
	await expect(section.getByText("排除路径", { exact: true })).toBeVisible();
	const timeout = section.getByRole("spinbutton", { name: "请求超时" });
	await expect(timeout).toHaveValue("5");
	await expect(timeout).toHaveAccessibleDescription("秒");
	await timeout.fill("1.001");
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toEqual({ request_timeout_seconds: 1.001 });
});

test("Discord 展示内容来自配置，JSON 草稿中的自定义名称不被丢弃", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "discord-presence.jsonc");
	await writeFile(file, '{"enabled":false}\n');
	await open(page, "服务集成");
	const section = settings(page).getByRole("region", { name: "Discord 状态", exact: true });
	await section.getByRole("button", { name: "discord-presence.jsonc", exact: true }).click();
	await section.getByRole("textbox", { name: "discordPresence 全局 JSONC", exact: true }).fill(JSON.stringify({
		enabled: true,
		profiles: { custom: { details: { idle: "Idle" }, state: "Custom", show_elapsed: false } },
	}));
	await section.getByRole("button", { name: "表单", exact: true }).click();
	const profile = section.getByRole("combobox", { name: "展示内容", exact: true });
	await profile.click();
	await expect(page.getByRole("option")).toHaveText(["精简", "标准", "详细", "custom"]);
	await page.keyboard.press("Escape");
	await selectSetting(page, "展示内容", "custom");
	await section.getByRole("switch", { name: "显示 Discord 状态", exact: true }).uncheck();
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toMatchObject({ enabled: false, profile: "custom", profiles: { custom: { state: "Custom" } } });
	await page.reload();
	await open(page, "服务集成");
	await expect(profile).toHaveText("custom");
});
