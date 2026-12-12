import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import type { Page } from "@playwright/test";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../../src/harness/workspace/config/loader.ts";
import type { ModuleConfigId } from "../../../../../src/harness/runtime/presentation/config/modules.ts";
import type { WebToolsConfig } from "../../../../../src/harness/tools/web/config-types.ts";
import { moduleField } from "../../../helpers/module-settings.ts";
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
async function expectOptions(page: Page, id: ModuleConfigId, path: string) {
	const field = moduleField(id, path);
	if (!field.choices?.length) throw new Error(`缺少单选项 ${id}.${path}`);
	const control = settings(page).getByRole("radiogroup", { name: field.title, exact: true });
	await expect(control.getByRole("radio")).toHaveCount(field.choices.length);
	for (const { label } of field.choices) await expect(control.getByRole("radio", { name: label, exact: true })).toBeVisible();
	return { ...field, choices: field.choices, control };
}

test("模块单选组采用 schema 选项，网页图片设置可保存、刷新和重置", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "web-tools.jsonc");
	await writeFile(file, "{}\n");
	await open(page, "网络访问");
	const media = await expectOptions(page, "webTools", "webfetch.media.mode");
	const initial = readDefaultJsoncConfigSync<WebToolsConfig>(CONFIG_DEFINITIONS.webTools).webfetch.media.mode;
	const initialChoice = media.choices.find(({ value }) => value === initial);
	const mode = media.choices.find(({ value }) => value !== initial);
	if (!initialChoice || !mode) throw new Error("网页图片缺少其他选项");
	const radio = (name: string) => media.control.getByRole("radio", { name, exact: true });
	await expect(radio(initialChoice.label)).toBeChecked();
	await expect(settings(page).getByRole("switch", { name: moduleField("webTools", "webfetch.cookies.enabled").title, exact: true })).toBeVisible();
	await radio(mode.label).check();
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toEqual({ webfetch: { media: { mode: mode.value } } });
	await selectSettingsCategory(page, "权限审批");
	for (const tool of ["write", "edit", "webfetch", "shell"]) await expectOptions(page, "approvalGate", `tools.${tool}.default_action`);
	await selectSettingsCategory(page, "文件处理");
	await expectOptions(page, "lsp", "diagnostics.min_severity");
	await selectSettingsCategory(page, "工具调用");
	await expectOptions(page, "tools", "shell.windows");

	await page.reload();
	await open(page, "网络访问");
	await expect(radio(mode.label)).toBeChecked();
	await settings(page).getByRole("button", { name: `重置${media.title}`, exact: true }).click();
	await expect(radio(initialChoice.label)).toBeChecked();
	await save(page);
	expect(parse(await readFile(file, "utf8"))).not.toHaveProperty("webfetch.media.mode");
});

test("代码智能直接展示排除路径和请求超时，保存小数秒", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "lsp.jsonc");
	await writeFile(file, "{}\n");
	await open(page, "文件处理");
	const section = settings(page).getByRole("region", { name: "代码智能", exact: true });
	await expect(section.getByText("高级选项")).toHaveCount(0);
	await expect(section.getByText(moduleField("lsp", "exclude_paths").title, { exact: true })).toBeVisible();
	const timeout = section.getByRole("spinbutton", { name: moduleField("lsp", "request_timeout_seconds").title, exact: true });
	const defaults = readDefaultJsoncConfigSync<{ request_timeout_seconds: number }>(CONFIG_DEFINITIONS.lsp);
	await expect(timeout).toHaveValue(String(defaults.request_timeout_seconds));
	await expect(timeout).toHaveAccessibleDescription("秒");
	const request_timeout_seconds = defaults.request_timeout_seconds === 1.001 ? 1.002 : 1.001;
	await timeout.fill(String(request_timeout_seconds));
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toEqual({ request_timeout_seconds });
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
	const field = moduleField("discordPresence", "profile");
	const { profiles } = readDefaultJsoncConfigSync<{ profiles: Record<string, unknown> }>(CONFIG_DEFINITIONS.discordPresence);
	const profile = section.getByRole("combobox", { name: field.title, exact: true });
	await profile.click();
	await expect(page.getByRole("option")).toHaveText([...Object.keys(profiles), "custom"]);
	await page.keyboard.press("Escape");
	await selectSetting(page, field.title, "custom");
	await section.getByRole("switch", { name: moduleField("discordPresence", "enabled").title, exact: true }).uncheck();
	await save(page);
	expect(parse(await readFile(file, "utf8"))).toMatchObject({ enabled: false, profile: "custom", profiles: { custom: { state: "Custom" } } });
	await page.reload();
	await open(page, "服务集成");
	await expect(profile).toHaveText("custom");
});
