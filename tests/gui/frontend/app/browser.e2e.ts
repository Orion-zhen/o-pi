import { writeConfigs } from "../../../helpers/configs.ts";
import { test, expect } from "../../helpers/fixture.ts";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startModelServer } from "../../../helpers/model-server.ts";
import { createCanvas } from "@napi-rs/canvas";
import { exerciseComposerRunning, exerciseSuggestions, openComposerTools } from "../features/chat/composer/composer-steps.ts";
import { prepareRichTools } from "../features/chat/tools/rich-tools-server.ts";
import { exerciseRichTools } from "../features/chat/tools/rich-tools-steps.ts";
import { exerciseTooltips } from "../ui/floating/tooltip-steps.ts";

let model: Awaited<ReturnType<typeof startModelServer>>;
let richTools: Awaited<ReturnType<typeof prepareRichTools>>;
test.beforeEach(async ({ workspace: { cwd, agentDir } }) => {
	await writeFile(path.join(cwd, "input.ts"), "export const answer = 42;\n");
	richTools = await prepareRichTools(agentDir);
	model = await startModelServer((request) => {
		const rich = richTools.respond(request);
		if (rich) return rich;
		if (JSON.stringify(request.messages.findLast((message) => message.role === "user")?.content)?.includes("验证长文阅读"))
			return { text: Array.from({ length: 6 }, (_, index) => `### 阅读画布 ${index + 1}\n\n导航和操作浮在内容上方，正文与代码保持清晰。Surface, content and controls.\n\n\`\`\`ts\nconst message = "Hello, 世界";\nconsole.log(message);\n\`\`\``).join("\n\n") };
		if (JSON.stringify(request.messages.findLast((message) => message.role === "user")?.content)?.includes("验证停止输出"))
			return { tool: "bash", args: { command: "printf 'composer-ready\\n'; sleep 30" } };
		const count = request.messages.filter((message) => message.role === "tool").length;
		if (count === 0) return { thinking: "先确认输入文件", text: "我先检查输入文件", tool: "read", args: { path: "input.ts" } };
		if (count === 1) return { thinking: "输入已确认，写入结果", text: "接下来写入验证结果", tool: "write", args: { path: "output.txt", content: "GUI tools OK\n" } };
		return { text: "GUI 验证完成", usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 } };
	});
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "gui-test", default_model: "test", enabled_models: ["gui-test/second", "gui-test/test"], retry: { enabled: false } },
		session: { compaction: { enabled: false } },
	});
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "gui-test": {
		api: "openai-completions", baseUrl: model.url, apiKey: "private-test-token",
		models: ["test", "second", "third"].map((id) => ({
			id, name: id, reasoning: id === "test", input: ["text", "image"], contextWindow: 128000, maxTokens: 4096,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		})),
	} } }));
});
test.afterEach(async () => { await model?.close(); await richTools?.close(); });

test.describe("浏览器交互", () => {

	test("悬停显示操作提示，打开工具详情或拖动时收起", async ({ gui: { page } }, info) => {
		test.skip(info.project.name !== "desktop", "鼠标悬停使用桌面视口");
		await exerciseTooltips(page);
	});

	test("深浅主题的普通悬停背景统一，选中态与按下态独立", async ({ gui: { page }, workspace: { agentDir } }, info) => {
		test.skip(info.project.name !== "desktop", "鼠标悬停使用桌面视口");
		const attachment = page.getByRole("button", { name: "附件", exact: true });
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		for (const theme of ["light", "dark"] as const) {
			await writeFile(path.join(agentDir, "configs", "gui.jsonc"), JSON.stringify({ theme }));
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
			await expect.poll(async () => {
				await attachment.hover();
				return attachment.evaluate((element) => getComputedStyle(element).backgroundColor);
			}).toMatch(/^rgb\(/);
			const background = await attachment.evaluate((element) => getComputedStyle(element).backgroundColor);
			const workspace = page.locator(".workspace-select").first();
			await workspace.hover();
			await expect(workspace).toHaveCSS("background-color", background);
			// 文件区标题是整行可点的展开器，悬停不加底色。
			const filesToggle = page.locator(".files-toggle");
			await filesToggle.hover();
			await expect(filesToggle).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
			if (theme === "light") {
				const starter = page.locator(".starter").first();
				await starter.hover();
				await expect(starter).toHaveCSS("background-color", background);
				await editor.fill("验证悬停颜色");
				await editor.press("ControlOrMeta+Enter");
				await expect(page.locator(".reply-answer")).toContainText("GUI 验证完成");
				await page.getByRole("button", { name: /^本轮过程/ }).click();
				await page.getByRole("button", { name: /^思考与工具.*工具调用/ }).first().click();
			}
			const activity = page.locator(".activity-summary").first();
			await expect.poll(async () => {
				await activity.hover();
				return activity.evaluate((element) => getComputedStyle(element).backgroundColor);
			}).toBe(background);
			const rename = page.locator(".history-session-row .row-action-button").first();
			await rename.locator("..").locator("..").hover();
			await rename.hover();
			await expect(rename).toHaveCSS("background-color", background);
			const stats = page.getByRole("tab", { name: "会话统计", exact: true });
			await stats.hover();
			await expect(stats).toHaveCSS("background-color", background);
			await stats.click();
			await expect(stats).not.toHaveCSS("background-color", background);
			const report = page.getByRole("tabpanel", { name: "会话统计", exact: true }).locator(".report-section > .disclosure-trigger").first();
			await report.hover();
			await expect(report).toHaveCSS("background-color", background);
			await page.getByRole("tab", { name: "会话树", exact: true }).click();
			await page.getByRole("button", { name: "模型", exact: true }).click();
			const models = page.getByRole("dialog", { name: "模型", exact: true });
			const model = models.locator(".model-row").first();
			await model.hover();
			await expect(model).toHaveCSS("background-color", background);
			await models.getByRole("button", { name: "关闭面板", exact: true }).click();
			await attachment.hover();
			await page.mouse.down();
			await expect(attachment).not.toHaveCSS("background-color", background);
			await page.mouse.move(0, 0);
			await page.mouse.up();
		}
	});

	test("真实工具、技能命令、导出和刷新恢复", async ({ gui: { page }, workspace: { cwd } }) => {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await exerciseSuggestions(page);
		const details = page.getByRole("dialog", { name: "上下文详情" });
		const openUsage = async () => {
			await openComposerTools(page);
			await page.getByRole("button", { name: /^上下文占用/ }).click();
		};
		const closeUsage = async () => {
			await page.keyboard.press("Escape");
			await expect(details).toBeHidden();
			const tools = page.getByRole("dialog", { name: "更多消息工具" });
			if (await tools.isVisible()) await page.keyboard.press("Escape");
			await expect(tools).toBeHidden();
		};
		await openUsage();
		await expect(details).toContainText("累计 tokens");
		await expect(details).not.toContainText("费用");
		await closeUsage();
		await editor.fill("验证真实工具");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".reply-answer")).toContainText("GUI 验证完成");
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("GUI tools OK\n");
		await openUsage();
		await expect(details).toContainText("估算费用$0.0000");
		await closeUsage();
		const process = page.getByRole("button", { name: /^本轮过程/ });
		await expect(process).toHaveAttribute("aria-expanded", "false");
		await process.click();
		await expect(page.locator(".transcript").getByText("我先检查输入文件", { exact: true })).toBeVisible();
		await expect(page.locator(".transcript").getByText("接下来写入验证结果", { exact: true })).toBeVisible();
		const activities = page.locator(".reply-activity");
		await expect(activities).toHaveCount(3);
		for (const activity of await activities.all()) await expect(activity).toHaveAttribute("data-state", "closed");
		await activities.first().locator(":scope > .disclosure-trigger").click();
		await expect(activities.first()).toHaveAttribute("data-state", "open");
		await page.reload();
		await expect(page.locator(".reply-answer")).toContainText("GUI 验证完成");
		await expect(process).toHaveAttribute("aria-expanded", "false");
		await page.locator(".session-heading button.session-name").click();
		const name = page.getByRole("textbox", { name: "会话名称", exact: true });
		await name.fill("标准交互验证");
		await name.press("Enter");
		await expect(page.getByText("标准交互验证", { exact: true }).first()).toBeVisible();
		await editor.fill("/skill");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".notices")).toContainText("Disclosed skills:");
		await expect(page.locator(".notices .disclosure-trigger")).toHaveAttribute("data-state", "open");
		await page.getByRole("button", { name: "清除通知" }).click();
		await expect(page.locator(".notices")).toHaveCount(0);
		await editor.fill("/skill");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".notices")).toContainText("Disclosed skills:");
		await editor.fill("验证时间线");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".notices .disclosure-trigger")).toHaveAttribute("data-state", "closed");
		const timeline = await page.locator(".transcript-content .message, .transcript-content .assistant-reply, .transcript-content .notices")
			.evaluateAll((els) => els.map((el) => el.matches(".notices") ? "notice" : el.matches(".message.user") ? "user" : "reply"));
		expect(timeline.join(",")).toContain("reply,notice,user");
		const exported = path.join(cwd, "export.html");
		const download = page.waitForEvent("download");
		await page.getByRole("button", { name: "会话操作", exact: true }).click();
		await page.getByRole("menuitem", { name: "导出 HTML", exact: true }).click();
		await (await download).saveAs(exported);
		await page.context().setOffline(true);
		await page.goto(pathToFileURL(exported).href);
		await expect(page).toHaveTitle("标准交互验证");
		await expect(page.locator(".reply-answer").first()).toContainText("GUI 验证完成");
		await expect(page.locator(".composer, .message-actions")).toHaveCount(0);
		await process.first().click();
		await activities.last().locator(":scope > .disclosure-trigger").click();
		await page.locator(".activity-summary").filter({ hasText: "output.txt" }).click();
		await expect(page.locator(".activity-body")).toContainText("GUI tools OK");
		expect(await page.evaluate(() => typeof (globalThis as Record<string, unknown>)["require"])).toBe("undefined");
	});

	test("键盘调整侧栏，长文上翻后返回最新消息", async ({ gui: { page } }) => {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("验证长文阅读");
		await editor.press("ControlOrMeta+Enter");
		await expect(page.locator(".reply-answer")).toContainText("阅读画布 6");
		if ((page.viewportSize()?.width ?? 0) > 1024) {
			for (const [label, selector, key] of [["调整左侧栏宽度", ".sidebar", "ArrowRight"], ["调整右侧栏宽度", ".session-sidebar", "ArrowLeft"]] as const) {
				const panel = page.locator(selector);
				const width = await panel.evaluate((element) => element.getBoundingClientRect().width);
				const handle = page.getByRole("separator", { name: label, exact: true });
				await handle.press(key);
				await expect.poll(() => panel.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(width);
				await expect(editor).toBeVisible();
				await handle.press("Home");
				await expect.poll(() => panel.evaluate((element) => element.getBoundingClientRect().width)).toBeCloseTo(width, 0);
			}
		}
		await page.locator(".transcript").hover();
		await page.mouse.wheel(0, -10000);
		const latest = page.getByRole("button", { name: "回到最新", exact: true });
		await expect(latest).toBeVisible();
		await latest.click();
		await expect(latest).toHaveCount(0);
		await expect.poll(() => page.locator(".transcript").evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(60);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	});

	test("一次发送九张图片，刷新后仍可按需加载", async ({ gui: { page } }) => {
		const images = Array.from({ length: 9 }, (_, i) => ({
			name: `image-${i}.png`, mimeType: "image/png", buffer: createCanvas(i + 1, 2).toBuffer("image/png"),
		}));
		await page.getByLabel("上传附件", { exact: true }).setInputFiles(images);
		await expect(page.locator(".attachment-previews img")).toHaveCount(images.length);
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("验证图片正文");
		await editor.press("ControlOrMeta+Enter");
		const attachments = page.locator(".message.user .attachment");
		async function checkImages() {
			await expect(page.locator(".reply-answer")).toContainText("GUI 验证完成");
			await expect(attachments).toHaveCount(images.length);
			await attachments.last().scrollIntoViewIfNeeded();
			await expect.poll(() => attachments.last().evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(images.length);
		}
		await checkImages();
		await page.reload();
		await checkImages();
	});

	test("运行时引导、跟进队列和停止", async ({ gui: { page } }) => {
		await exerciseComposerRunning(page);
	});

	test("搜索并读取网页", async ({ gui: { page } }) => {
		await exerciseRichTools(page);
	});
});
