import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../helpers/fixture.ts";

const cacheLabel = "hf cache · " + "model-variant-".repeat(5) + "Q4";
test.beforeEach(async ({ workspace: { agentDir } }) => {
	const extensions = path.join(agentDir, "extensions");
	await mkdir(extensions);
	const models = [
		{ id: "cached", label: cacheLabel, rank: 2 }, { id: "preset", label: "preset" },
		{ id: "secondary", label: "hf cache", rank: 1 }, { id: "primary" },
		{ id: "mini", name: "Mini", label: "recommended" }, { id: "other-mini", name: "Mini" },
	].map((model) => ({ name: "Qwen", ...model, reasoning: false, input: ["text"], contextWindow: 128000,
		maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
	await writeFile(path.join(extensions, "catalog.ts"), `export default (pi) => pi.registerProvider("local", {
		api: "openai-completions", baseUrl: "http://127.0.0.1", apiKey: "fixture", models: ${JSON.stringify(models)}
	});`);
	await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "never",
		defaultProvider: "local", defaultModel: "cached", enabledModels: ["local/cached", "local/preset", "local/mini"] }));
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
