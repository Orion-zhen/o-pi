import { writeConfigs } from "../../../../helpers/configs.ts";
import { modelSnapshot } from "../../../helpers/model-snapshot.ts";
import { parse } from "jsonc-parser";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../helpers/fixture.ts";
import { selectSettingsCategory } from "../../../helpers/settings-steps.ts";

const cacheLabel = "hf cache · " + "model-variant-".repeat(5) + "Q4";
test.beforeEach(async ({ page, workspace: { agentDir } }) => {
	const models = [
		{ id: "cached", label: cacheLabel, rank: 2 }, { id: "preset", label: "preset" },
		{ id: "secondary", label: "hf cache", rank: 1 }, { id: "primary" },
		{ id: "mini", name: "Mini", label: "recommended" }, { id: "other-mini", name: "Mini" },
	].map((model) => ({ name: "Qwen", ...model, reasoning: false, input: ["text"], contextWindow: 128000,
		maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { local: {
		api: "openai-completions", baseUrl: "http://127.0.0.1", apiKey: "fixture", models: models.map(({ id, name }) => ({ id, name })),
	} } }));
	await modelSnapshot(page, snapshot => {
		for (const item of snapshot.models ?? []) {
			const model = models.find(m => item.provider === "local" && m.id === item.id);
			if (model) Object.assign(item, { label: model.label, rank: model.rank });
		}
	});
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "local", default_model: "cached", enabled_models: ["local/cached", "local/preset", "local/mini"] },
	});
});

test("搜索标题模型并用键盘选中", async ({ gui: { page } }) => {
	if (test.info().project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, "对话交互");
	const model = page.getByRole("combobox", { name: "标题模型", exact: true });
	await model.click();
	const search = page.getByRole("textbox", { name: "搜索模型" });
	await search.fill("local/mini");
	await search.press("ArrowDown");
	await expect(page.getByRole("option").filter({ hasText: "local/mini" })).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(model).toBeFocused();
	await expect(model).toContainText("Mini");
});

test("模型偏好成对保存和重置默认服务与模型，保留常用列表", async ({ gui: { page }, workspace: { agentDir } }) => {
	if (test.info().project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await selectSettingsCategory(page, "模型偏好");
	const panel = page.getByRole("dialog", { name: "设置", exact: true });
	const model = panel.getByRole("combobox", { name: "默认模型", exact: true });
	const save = panel.getByRole("button", { name: "保存", exact: true });
	const stored = async (): Promise<unknown> => parse(await readFile(path.join(agentDir, "configs", "model.jsonc"), "utf8"));
	const enabled_models = ["local/cached", "local/preset", "local/mini"];
	await model.click();
	await page.getByRole("option").filter({ hasText: "local/mini" }).click();
	await expect(model).toContainText("Mini");
	await save.click();
	await expect.poll(stored).toEqual({ default_provider: "local", default_model: "mini", enabled_models });
	await panel.getByRole("button", { name: "重置默认模型", exact: true }).click();
	await expect(model).toContainText("自动选择");
	await save.click();
	await expect.poll(stored).toEqual({ enabled_models });
});

test("提供方标签可区分同名模型，长标签换行且不改变常用顺序", async ({ gui: { page } }) => {
	const trigger = page.getByRole("combobox", { name: "模型", exact: true });
	await expect(trigger).toMatchAriaSnapshot('- combobox "模型": Qwen');
	await trigger.click();
	const options = page.getByRole("option");
	await expect(options.nth(0)).toContainText(cacheLabel);
	await expect(options.nth(1)).toContainText("preset");
	await expect(options.nth(2)).toHaveText("Mini");
	const note = options.first().getByText(cacheLabel, { exact: true });
	await expect(note).toBeInViewport({ ratio: 1 });
	expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
	await options.filter({ hasText: "管理模型" }).click();
	const panel = page.getByRole("dialog", { name: "模型", exact: true });
	await expect(panel.getByText("recommended", { exact: true })).toBeVisible();
	const available = panel.getByRole("region", { name: "可用模型", exact: true });
	const search = panel.getByRole("textbox", { name: "搜索模型" });
	await search.fill("Qwen");
	await expect(available.locator(".model-name small")).toHaveText(["local/primary", "local/secondary"]);
	await search.fill("HF cache");
	await expect(available.locator(".model-name small")).toHaveText(["local/secondary"]);
	const selected = panel.getByRole("region", { name: "已选模型", exact: true });
	await expect(selected.locator(".model-name small")).toHaveText(["local/cached"]);
	await expect(selected.getByText(cacheLabel, { exact: true })).toBeVisible();
});
