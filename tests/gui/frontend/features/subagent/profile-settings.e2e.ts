import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configureModel } from "../../../../helpers/model-fixture.ts";
import { test, expect } from "../../../helpers/fixture.ts";
import { selectSetting, selectSettingsCategory } from "../../../helpers/settings-steps.ts";

test.beforeEach(async ({ workspace: { agentDir } }) => {
	await configureModel(agentDir, "http://localhost:1", "fixture", { reasoning: true });
});

test("修复共享预设，新建同名 Pi 预设覆盖它，删除后恢复共享预设", async ({ gui: { page }, workspace: { home, agentDir } }) => {
	const dir = join(home, ".agents", "agents");
	const shared = join(dir, "scout.md");
	const pi = join(agentDir, "agents", "scout.md");
	await mkdir(dir, { recursive: true });
	await writeFile(shared, "---\nname: scout\ndescription: Shared\n---\n");
	if (test.info().project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, "子代理");
	const dialog = page.getByRole("dialog", { name: "设置", exact: true });
	const section = dialog.getByRole("region", { name: "代理预设" });
	const button = (name: string) => dialog.getByRole("button", { name, exact: true });
	const input = (name: string) => section.getByRole("textbox", { name, exact: true });
	const save = async () => {
		await button("保存").click();
		await expect(dialog.getByRole("status", { name: "已保存" })).toBeVisible();
	};

	await button("展开 scout.md").click();
	await expect(section.getByRole("alert")).toContainText("tools is required");
	await input("预设 Markdown").fill("---\nname: scout\ndescription: Shared\ntools: read\nextra: 1 # keep\n---\nInspect files.");
	await button("表单").click();
	await input("描述").fill("共享搜索");
	await save();
	const repaired = await readFile(shared, "utf8");
	expect(repaired).toContain("description: 共享搜索");
	expect(repaired).toContain("extra: 1 # keep");

	await button("添加预设").click();
	await input("名称").fill("scout");
	await input("描述").fill("代码搜索");
	await section.getByRole("combobox", { name: "模型", exact: true }).click();
	await page.getByRole("option", { name: /fixture\/test/ }).click();
	await selectSetting(page, "思考等级", "high");
	await section.getByRole("switch", { name: "项目上下文" }).click();
	await button("编辑可用工具").click();
	await section.getByRole("checkbox", { name: "read", exact: true }).check();
	await input("角色指令").fill("返回文件路径。");
	await button("scout.md").click();
	await expect(input("预设 Markdown")).toContainText("fixture/test:high");
	await save();
	const saved = await readFile(pi, "utf8");
	expect(saved).toContain("project-context: false");
	expect(saved).toContain("tools: read");
	expect(saved).toContain("返回文件路径。");
	await expect(section).toContainText("已被 .pi 覆盖");

	const local = section.locator(".profile-row").filter({ hasText: "代码搜索" });
	await local.getByRole("button", { name: "删除预设 scout" }).click();
	await save();
	await expect(section).not.toContainText("已被 .pi 覆盖");
	await expect(readFile(pi, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	expect(await readFile(shared, "utf8")).toBe(repaired);
});
