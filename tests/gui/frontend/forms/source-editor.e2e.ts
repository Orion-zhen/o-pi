import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "jsonc-parser";
import { test, expect } from "../../helpers/fixture.ts";
import { openSettings } from "../../helpers/settings-steps.ts";

test("GUI 源码编辑支持缩进和撤销，切回表单后统一保存", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs", "gui.jsonc");
	await writeFile(file, "{}\n");
	const panel = await openSettings(page, "界面外观");
	await panel.getByRole("button", { name: "gui.jsonc", exact: true }).click();
	const source = panel.getByRole("textbox", { name: "GUI 设置 JSONC", exact: true });
	await expect(page.getByRole("dialog")).toHaveCount(1);
	await expect(panel.getByRole("radiogroup", { name: "主题", exact: true })).toHaveCount(0);
	const content = '{\n\t// 注释\n\t"theme": "dark",\n\t"send_shortcut": "enter"\n}\n';
	await source.fill(content);
	await expect(panel.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
	await expect(panel.locator(".cm-lineNumbers")).toBeVisible();
	await source.press("ControlOrMeta+Home");
	await source.press("ArrowDown");
	await source.press("Tab");
	await expect.poll(() => source.locator(".cm-line").nth(1).textContent()).toBe("\t\t// 注释");
	await source.press("ControlOrMeta+z");
	await expect.poll(() => source.locator(".cm-line").nth(1).textContent()).toBe("\t// 注释");
	expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
	await panel.getByRole("button", { name: "表单", exact: true }).click();
	await expect(panel.getByRole("radiogroup", { name: "主题", exact: true }).getByRole("radio", { name: "深色", exact: true })).toBeChecked();
	await panel.getByRole("button", { name: "gui.jsonc", exact: true }).click();
	await panel.getByRole("button", { name: "保存", exact: true }).click();
	await expect(panel.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
	expect(await readFile(file, "utf8")).toBe(content);
});

test("会话配置源码保存后写入文件并更新会话表单", async ({ gui: { page }, workspace: { agentDir } }) => {
	const file = path.join(agentDir, "configs/session.jsonc");
	const panel = await openSettings(page, "对话交互");
	await panel.getByRole("region", { name: "消息队列", exact: true }).getByRole("button", { name: "session.jsonc", exact: true }).click();
	const source = panel.getByRole("textbox", { name: "设置 JSONC", exact: true });
	const original = await readFile(file, "utf8");
	const content = JSON.stringify({ ...JSON.parse(original), images: { auto_resize: false } }, null, 2);
	await source.fill(content);
	await panel.getByRole("button", { name: "保存", exact: true }).click();
	await expect(panel.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
	expect(parse(await readFile(file, "utf8"))).toMatchObject({ images: { auto_resize: false } });
	await panel.getByRole("button", { name: "表单", exact: true }).click();
	await expect(panel.getByRole("switch", { name: "自动缩放图片", exact: true })).not.toBeChecked();
});
