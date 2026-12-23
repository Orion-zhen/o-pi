import { configureModel } from "../../../../../helpers/model-fixture.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../../helpers/fixture.ts";
import { startModelServer } from "../../../../../helpers/model-server.ts";

let model: Awaited<ReturnType<typeof startModelServer>>;
let release: () => void;
test.beforeEach(async ({ workspace: { agentDir, cwd } }) => {
	const gate = Promise.withResolvers<void>();
	release = gate.resolve;
	model = await startModelServer(async request => {
		const user = JSON.stringify(request.messages.findLast(message => message.role === "user")?.content);
		const calls = request.messages.filter(message => message.role === "tool").length;
		if (user?.includes("CHILD_EDIT")) {
			if (!calls) return { tool: "read", args: { path: "sample.ts" } };
			if (calls === 1) return { tool: "edit", args: { path: "sample.ts", edits: [{ old: "value = 1", new: "value = 42" }] } };
			await gate.promise;
			return { text: "CHILD_COMPLETE", usage: { prompt_tokens: 31900, completion_tokens: 100, total_tokens: 32000 } };
		}
		return calls ? { text: "主任务完成" } : { tool: "subagent", args: { profile: "gui-worker", task: "CHILD_EDIT", cwd: "src" } };
	});
	await configureModel(agentDir, model.url, "subagent-test", { reasoning: true, settings: { default_thinking_level: "low", default_tools: ["subagent"] } });
	await writeFile(path.join(agentDir, "configs", "subagent.jsonc"), '{"default_thinking_level":"high"}');
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
	await mkdir(path.join(agentDir, "agents"), { recursive: true });
	await writeFile(path.join(agentDir, "agents", "gui-worker.md"), "---\nname: gui-worker\ndescription: GUI 验证\ntools: read, edit\n---\n完成子任务。\n");
	await mkdir(path.join(cwd, "src"));
	await writeFile(path.join(cwd, "src", "sample.ts"), "export const value = 1;\n");
});
test.afterEach(async () => { release(); await model?.close(); });

test("运行中检查真实 diff，关闭不取消，刷新父会话后仍可回放", async ({ gui: { page }, workspace: { cwd } }) => {
	const editor = page.getByRole("textbox", { name: "消息", exact: true });
	await editor.fill("启动子任务");
	await editor.press("ControlOrMeta+Enter");
	const card = page.getByRole("button", { name: "打开 gui-worker 子会话" });
	const reader = page.getByRole("region", { name: "gui-worker", exact: true });
	await card.getByText("CHILD_EDIT").click();
	await expect(reader.getByRole("heading", { name: "gui-worker" })).toBeVisible();
	await expect(reader.getByRole("textbox")).toHaveCount(0);
	await expect(reader.locator(".user-bubble")).toContainText("CHILD_EDIT");
	const edit = reader.locator(".tool-activity").filter({ has: page.getByText("修改", { exact: true }) });
	await expect(edit.locator(".activity-summary")).toContainText("完成");
	await expect(reader.locator("header .subagent-model")).toHaveText("subagent-test/test:high");
	const usage = reader.getByRole("button", { name: /^上下文占用 .*%$/ });
	await usage.click();
	await expect(page.getByRole("dialog", { name: "上下文详情" })).toContainText("上下文容量128,000");
	await page.keyboard.press("Escape");
	await edit.locator(".activity-summary").click();
	await expect(edit.getByLabel("变更", { exact: true })).toContainText("value = 42");
	await reader.getByRole("button", { name: "返回主会话" }).click();
	await expect(card).toBeFocused();
	await expect(card.locator(".subagent-model")).toHaveText("subagent-test/test:high");
	await expect(card).toContainText("执行中");
	release();
	await expect(page.locator(".reply-answer")).toContainText("主任务完成");
	expect(await readFile(path.join(cwd, "src", "sample.ts"), "utf8")).toContain("value = 42");
	await page.reload();
	await expect(page.locator(".reply-answer")).toContainText("主任务完成");
	await page.locator(".assistant-reply .reply-activity > .disclosure-trigger").click();
	await expect(card.locator(".subagent-model")).toHaveText("subagent-test/test:high");
	await card.focus();
	await card.press("Enter");
	await expect(reader.locator(".reply-answer")).toContainText("CHILD_COMPLETE");
	await expect(usage).toHaveAccessibleName("上下文占用 25.0%");
	await reader.locator(".reply-activity > .disclosure-trigger").click();
	await edit.locator(".activity-summary").click();
	await expect(edit.getByLabel("变更", { exact: true })).toContainText("value = 42");
});
