import { configureModel } from "../../../../../helpers/model-fixture.ts";
import { writeMcpFixture } from "../../../../../helpers/mcp-fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../../../helpers/fixture.ts";
import { startModelServer } from "../../../../../helpers/model-server.ts";

test.describe("codemode", () => {
	let model: Awaited<ReturnType<typeof startModelServer>>;
	test.beforeEach(async ({ workspace: { cwd, agentDir } }) => {
		model = await startModelServer((request) => {
			if (request.messages.some(message => message.role === "tool")) return { text: "嵌套验证完成" };
			const input = JSON.stringify(request.messages);
			if (input.includes("读取脚本参考")) {
				const description = request.tools?.find(tool => tool.function.name === "codemode")?.function.description;
				const path = description?.match(/opi:\/\/docs\/[^\s]+\.md/)?.[0];
				return { tool: "codemode", args: { code: `text((await tools.read({path:${JSON.stringify(path)}})).slice(0, 100))` } };
			}
			return input.includes("验证变更")
				? { tool: "codemode", args: { code: 'await tools.read({path:"sample.ts"}); await tools.edit({path:"sample.ts",edits:[{old:"value = 1",new:"value = 2"}]}); await tools.write({path:"created.ts",content:"export const created = 3;\\n"}); await tools.write({path:"sample.ts",content:"export const replaced = 4;\\n"}); await tools.mcp__fixture__probe({});' } }
				: { tool: "codemode", args: { code: 'const r = await tools.find({query:"sample"}); try { await tools.read({path:"missing.ts"}); } catch {} await tools.mcp__fixture__probe({}); text(r.matches[0].path);' } };
		});
		const script = await writeMcpFixture(cwd, { delayMs: 2500 });
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: {
			fixture: { command: process.execPath, args: [script], exposure: "codemode" },
		} }));
		await writeFile(path.join(cwd, "sample.ts"), "export const value = 1;\n");
		await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
		await configureModel(agentDir, model.url, "fixture", { reasoning: false, settings: {
			default_tools: ["read", "find", "write", "edit", "skill", "subagent", "codemode"],
		} });
	});
	test.afterEach(async () => { await model?.close(); });

	test("按模型收到的路径读取随包脚本参考", async ({ gui: { page } }) => {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("读取脚本参考");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".reply-answer")).toContainText("嵌套验证完成");
		expect(model.requests.at(-1)?.messages.find(message => message.role === "tool")?.content).toContain("# Codemode");
	});

	test("write 和 edit 在执行中及刷新后展示真实 diff，不增加模型输出", async ({ gui: { page } }) => {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("验证变更");
		await editor.press("ControlOrMeta+Enter");
		const tool = page.locator("section.tool-activity").filter({ has: page.getByRole("button", { name: /^codemode/ }) });
		await expect(tool.getByRole("button", { name: /probe/ })).toBeVisible();
		const edit = tool.locator(".tool-activity").filter({ has: page.getByRole("button", { name: /^修改/ }) });
		const writes = tool.locator(".tool-activity").filter({ has: page.getByRole("button", { name: /^写入/ }) });
		await expect(writes).toHaveCount(2);
		await edit.locator(".activity-summary").click();
		await expect(edit.getByLabel("变更", { exact: true })).toContainText("value = 2");
		await expect(page.locator(".reply-answer")).toContainText("嵌套验证完成");
		expect(JSON.stringify(model.requests.at(-1)?.messages.filter((message) => message.role === "tool")))
			.not.toContain("export const");
		await page.reload();
		await expect(page.locator(".reply-answer")).toContainText("嵌套验证完成");
		await page.locator(".assistant-reply .reply-activity > .disclosure-trigger").click();
		await tool.getByRole("button", { name: /^codemode/ }).click();
		await edit.locator(".activity-summary").click();
		await expect(edit.getByLabel("变更", { exact: true })).toContainText("value = 1");
		await expect(edit.getByLabel("变更", { exact: true })).toContainText("value = 2");
		for (const row of await writes.all()) await row.locator(".activity-summary").click();
		await expect(writes.nth(0).getByLabel("变更", { exact: true })).toContainText("created = 3");
		await expect(writes.nth(1).getByLabel("变更", { exact: true })).toContainText("value = 2");
		await expect(writes.nth(1).getByLabel("变更", { exact: true })).toContainText("replaced = 4");
	});

	test("可用工具计数、层级选择与实时调用在刷新后保持一致", async ({ gui: { page } }, info) => {
		const phone = info.project.name === "phone";
		const counter = page.locator(".tool-count");
		const count = counter.locator(".animated-number-target");
		const panel = page.getByRole("dialog", { name: "工具选择", exact: true });
		const close = panel.getByRole("button", { name: "关闭面板", exact: true });
		const expandFixture = panel.getByRole("button", { name: "展开 fixture", exact: true });
		const expectSelectionCount = async (value: number, mode: "codemode" | "normal") => {
			if (phone) await expect(count).toHaveCount(0);
			else await expect(count).toHaveText(String(value));
			await expect(counter).toHaveAttribute("aria-label", `工具：可用 ${value} 个${mode === "codemode" ? "，codemode 模式" : ""}，MCP 已启用`);
		};
		await expect(counter).toHaveAccessibleName(/^工具：可用 \d+ 个，codemode 模式，MCP 已启用$/);
		await counter.click();
		const toolRow = panel.locator(".list-row").filter({ has: page.getByRole("checkbox", { name: "codemode", exact: true }) });
		await toolRow.getByRole("button", { name: "展开 codemode 的描述" }).click();
		await expect(toolRow.locator(".tool-description-full")).toBeVisible();
		await toolRow.getByRole("button", { name: "收起 codemode 的描述" }).click();
		await expect(toolRow.locator(".tool-description-full")).toBeHidden();
		await expect(panel.getByRole("checkbox", { name: "tool_search", exact: true })).toHaveCount(0);
		await expect(panel.getByRole("checkbox", { name: "subagent", exact: true })).toBeEnabled();
		await expandFixture.click();
		const probe = panel.getByRole("checkbox", { name: "mcp__fixture__probe", exact: true });
		await expect(probe).toBeChecked();
		const codemodeCount = await panel.locator('.list-row > [role="checkbox"][aria-checked="true"]:not([aria-label="codemode"])').count();
		await expectSelectionCount(codemodeCount, "codemode");
		await panel.getByRole("checkbox", { name: "skill", exact: true }).click();
		await expectSelectionCount(codemodeCount - 1, "codemode");
		await panel.getByRole("checkbox", { name: "skill", exact: true }).click();
		await expectSelectionCount(codemodeCount, "codemode");
		await panel.getByRole("checkbox", { name: "find", exact: true }).click();
		await expect(panel.getByRole("checkbox", { name: "find", exact: true })).not.toBeChecked();
		await expectSelectionCount(codemodeCount - 1, "codemode");
		await panel.getByRole("checkbox", { name: "codemode", exact: true }).click();
		await expect(panel.getByRole("checkbox", { name: "codemode", exact: true })).not.toBeChecked();
		await expect(panel.getByRole("checkbox", { name: "tool_search", exact: true })).toBeChecked();
		await expect(panel.getByRole("checkbox", { name: "tool_search", exact: true })).toBeDisabled();
		const normalCount = await panel.locator(':scope .tool-selection > .list-row > [role="checkbox"][aria-checked="true"]').count();
		await expect(panel.locator(".tool-selection > .tool-selection-children")).toHaveCount(0);
		await expect(panel.getByRole("checkbox", { name: "find", exact: true })).not.toBeChecked();
		await expectSelectionCount(normalCount, "normal");
		await panel.getByRole("checkbox", { name: "find", exact: true }).click();
		await expectSelectionCount(normalCount + 1, "normal");
		await probe.click();
		await expect(probe).not.toBeChecked();
		await probe.click();
		await expect(probe).toBeChecked();
		await panel.getByRole("checkbox", { name: "codemode", exact: true }).click();
		await expect(panel.getByRole("checkbox", { name: "codemode", exact: true })).toBeChecked();
		await page.screenshot({ path: info.outputPath("tool-selection.png") });
		await expectSelectionCount(codemodeCount, "codemode");
		await close.click();
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("查找 sample 文件");
		await editor.press("ControlOrMeta+Enter");
		const tool = page.locator("section.tool-activity").filter({ has: page.getByRole("button", { name: /^codemode/ }) });
		await expect(tool.getByRole("button", { name: /probe/ })).toBeVisible();
		await expect(tool.getByRole("button", { name: /^查找.*完成/ })).toBeVisible();
		await expect(tool.getByRole("button", { name: /^读取.*执行失败/ })).toBeVisible();
		await expect(tool.locator('.tool-parameters > .disclosure-trigger').first()).toHaveAttribute("aria-expanded", "false");
		await page.screenshot({ path: info.outputPath("codemode-running.png") });
		await expect(page.locator(".reply-answer")).toContainText("嵌套验证完成");
		const request = model.requests.find((request) => Array.isArray(request.messages));
		expect(request?.tools?.map((tool) => tool.function.name).sort()).toEqual(["codemode", "skill", "subagent"]);
		const description = request?.tools?.find((tool) => tool.function.name === "codemode")?.function.description;
		expect(description).toContain("api(");
		expect(JSON.stringify(request?.messages)).toContain("find(args:");
		await expectSelectionCount(codemodeCount, "codemode");
		const toolResult = model.requests.findLast((request) => Array.isArray(request.messages))?.messages.find((message) => message.role === "tool");
		expect(JSON.stringify(toolResult)).toContain("sample.ts");
		expect(JSON.stringify(toolResult)).not.toContain("Script failed");
		await page.reload();
		await expectSelectionCount(codemodeCount, "codemode");
		await expect(page.locator(".reply-answer")).toContainText("嵌套验证完成");
		await page.locator(".assistant-reply .reply-activity > .disclosure-trigger").click();
		await tool.getByRole("button", { name: /^codemode/ }).click();
		await expect(tool).toContainText("脚本完成");
		await expect(tool.locator(".tool-activity")).toHaveCount(3);
		await expect(tool.getByRole("button", { name: /^查找/ })).toContainText("sample");
		const output = tool.locator(".tool-parameters").filter({ has: page.getByRole("button", { name: "输出给模型" }) });
		await output.getByRole("button", { name: "输出给模型" }).click();
		await expect(output).toContainText("sample.ts");
		await counter.click();
		await panel.getByRole("checkbox", { name: "codemode", exact: true }).click();
		await expect(panel.getByRole("checkbox", { name: "codemode", exact: true })).not.toBeChecked();
		await close.click();
		await expect(tool.locator(".tool-activity")).toHaveCount(3);
		await editor.fill("普通模式继续");
		await editor.press("ControlOrMeta+Enter");
		await expect.poll(() => model.requests.findLast((request) => Array.isArray(request.messages))?.tools?.length).toBe(normalCount + 1);
		expect(model.requests.findLast((request) => Array.isArray(request.messages))?.tools?.map((tool) => tool.function.name)).toContain("tool_search");
		await expectSelectionCount(normalCount + 1, "normal");
	});
});
