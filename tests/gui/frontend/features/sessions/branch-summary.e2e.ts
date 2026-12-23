import { writeConfigs } from "../../../../helpers/configs.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { startModelServer } from "../../../../helpers/model-server.ts";
import { test, expect } from "../../../helpers/fixture.ts";
import { storeSession } from "../../../../helpers/session-fixture.ts";

let finish: PromiseWithResolvers<void>;
let model: Awaited<ReturnType<typeof startModelServer>>;
test.beforeEach(async ({ workspace: { cwd, agentDir } }) => {
	finish = Promise.withResolvers<void>();
	model = await startModelServer(async () => {
		await finish.promise;
		return { text: "已验证的结论", usage: { prompt_tokens: 51, completion_tokens: 3, total_tokens: 54 } };
	});
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "gui-test", default_model: "test" },
	});
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
		"gui-test": { api: "openai-completions", baseUrl: model.url, apiKey: "fixture", models: [{ id: "test" }] },
	} }), { mode: 0o600 });
	await storeSession({ cwd, agentDir, provider: "gui-test", name: "分支任务" });
});
test.afterEach(async () => { finish.resolve(); await model.close(); });

test("从会话树自定义分支总结，切换后可查看全树统计和保温状态", async ({ gui: { page } }, info) => {
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "分支任务", exact: true }).click();
	await expect(page.locator(".message.user")).toContainText("历史问题");
	const open = page.getByRole("button", { name: "展开会话信息" });
	if (info.project.name === "phone") await open.click();
	await page.getByRole("tab", { name: "会话树" }).click();
	const row = page.locator(".tree-row").filter({ hasText: "历史问题" });
	await row.getByRole("button", { name: "总结后切换" }).click();
	const dialog = page.getByRole("dialog", { name: "分支总结" });
	await dialog.getByRole("checkbox", { name: "替换默认总结指令" }).check();
	await expect(dialog.getByRole("button", { name: "总结后切换" })).toBeDisabled();
	await dialog.getByRole("textbox", { name: "总结要求" }).fill("只保留已验证的结论");
	await dialog.getByRole("button", { name: "自定义总结后切换" }).click();
	if (info.project.name === "phone") await page.getByRole("button", { name: "收起会话信息" }).click();
	await expect(page.locator(".connection-status")).toContainText("正在总结分支");
	await expect(page.getByRole("button", { name: "停止总结", exact: true })).toBeEnabled();
	finish.resolve();
	if (info.project.name === "phone") await open.click();
	await expect(page.locator(".tree-row").filter({ hasText: "已验证的结论" })).toBeVisible();
	expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain("只保留已验证的结论");
	await page.getByRole("tab", { name: "会话统计" }).click();
	const report = page.getByRole("tabpanel", { name: "会话统计" });
	await report.getByRole("button", { name: "缓存保温" }).click();
	await expect(report.getByText("等待首次请求")).toBeVisible();
	await report.getByRole("button", { name: "会话详情" }).click();
	await expect(report.getByRole("button", { name: "复制文件路径" })).toBeVisible();
	await expect(report.getByText("消息总数").locator("..").locator("dd")).toHaveText("2");
	await expect(report.locator(".report-dashboard")).toContainText("压缩与分支摘要");
});
