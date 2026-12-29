import { configureModel } from "../../../../helpers/model-fixture.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect } from "../../../helpers/fixture.ts";
import { startModelServer } from "../../../../helpers/model-server.ts";

let model: Awaited<ReturnType<typeof startModelServer>>;
test.beforeEach(async ({ workspace: { cwd, agentDir, home } }) => {
	await mkdir(path.join(cwd, "src"));
	await writeFile(path.join(cwd, "src/main.ts"), "export const answer = 42;\n");
	await writeFile(path.join(cwd, "src/README.md"), "# 文件链接预览\n\n![配图](../diagram.svg)\n\n[实现](./main.ts)\n");
	await writeFile(path.join(cwd, "引用 空格.md"), "中文和空格文件名\n");
	await writeFile(path.join(cwd, "diagram.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><circle cx="450" cy="450" r="400"/></svg>');
	await writeFile(path.join(home, "outside.txt"), "工作区外的文件\n");
	const image = path.join(home, "示意图.svg");
	await writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"></svg>');
	const text = [
		"[相对路径](src/main.ts#L42)",
		`[绝对路径](${path.join(cwd, "src/README.md")}:1)`,
		`[文件 URI](${pathToFileURL(path.join(cwd, "引用 空格.md")).href})`,
		"[不存在](missing.ts)",
		"[上级文件](../outside.txt)",
		`![外部图片](${pathToFileURL(image).href})`,
		"[网站](https://example.invalid/document)",
		"`src/main.ts`",
		"![示意图](./diagram.svg) ![远程](https://example.invalid/image.png)",
	].join("\n\n");
	model = await startModelServer(() => ({ text }));
	await configureModel(agentDir, model.url, "file-links-test");
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false}');
});
test.afterEach(async () => { await model?.close(); });

test("聊天 Markdown 展示工作区内外的本机图片，悬停看路径、点击看大图", async ({ gui: { page } }) => {
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("展示示意图");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	const image = page.getByRole("img", { name: "示意图", exact: true });
	await expect(image).toHaveJSProperty("naturalWidth", 900);
	await expect(page.getByRole("img", { name: "外部图片", exact: true })).toHaveJSProperty("naturalWidth", 120);
	await expect(page.getByRole("img", { name: "远程" })).toHaveCount(0);
	await image.hover();
	await expect(page.getByRole("tooltip", { name: "./diagram.svg", exact: true })).toBeVisible();
	await image.click();
	const dialog = page.getByRole("dialog", { name: "图片预览" });
	const zoom = dialog.getByRole("textbox", { name: "图片缩放比例" });
	await expect(zoom).toBeEnabled();
	const original = await zoom.inputValue();
	await zoom.fill("233");
	await zoom.press("Escape");
	await expect(zoom).toHaveValue(original);
	await dialog.getByLabel("图片正文").focus();
	await dialog.getByRole("button", { name: "放大图片" }).hover();
	await expect(page.getByRole("tooltip", { name: "放大图片" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});

test("聊天文件链接打开右侧文件预览，刷新后仍可用且网页链接不受影响", async ({ gui: { page } }) => {
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("输出文件链接");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	const reply = page.locator('.assistant-reply[data-state="completed"]');
	await expect(reply).toContainText("文件 URI");
	const url = page.url();
	const sidebar = page.getByRole("complementary", { name: "会话信息", exact: true });
	for (const [label, name, content] of [
		["相对路径", "main.ts", "export const answer = 42;"],
		["绝对路径", "README.md", "文件链接预览"],
		["文件 URI", "引用 空格.md", "中文和空格文件名"],
		["上级文件", "outside.txt", "工作区外的文件"],
	] as const) {
		await reply.getByRole("link", { name: label, exact: true }).click();
		await expect(sidebar).toBeVisible();
		await expect(sidebar.getByRole("tab", { name: "文件", exact: true })).toHaveAttribute("aria-selected", "true");
		await expect(sidebar.locator(".file-preview-path")).toHaveText(name);
		await expect(sidebar.getByLabel("文件内容", { exact: true })).toContainText(content);
		if (name === "README.md") {
			await expect(sidebar.getByRole("heading", { name: content })).toBeVisible();
			await expect(sidebar.getByRole("img", { name: "配图" })).toHaveJSProperty("naturalWidth", 900);
			await sidebar.getByRole("radio", { name: "源码" }).click();
			await expect(sidebar.getByLabel("文件内容")).toContainText("# 文件链接预览");
			await sidebar.getByRole("radio", { name: "预览" }).click();
			await sidebar.getByRole("link", { name: "实现" }).click();
			await expect(sidebar.getByLabel("文件内容")).toContainText("export const answer = 42;");
		}
		expect(page.url()).toBe(url);
		expect(page.context().pages()).toHaveLength(1);
		if (label === "相对路径") await sidebar.getByRole("tab", { name: "会话统计", exact: true }).click();
		await page.getByRole("button", { name: "收起会话信息", exact: true }).click();
	}
	await reply.getByRole("link", { name: "不存在", exact: true }).click();
	await expect(sidebar.getByRole("alert")).toContainText("ENOENT");
	expect(page.url()).toBe(url);
	await page.reload();
	await reply.getByRole("link", { name: "相对路径", exact: true }).click();
	await expect(sidebar.getByLabel("文件内容", { exact: true })).toContainText("export const answer = 42;");
	await page.getByRole("button", { name: "收起会话信息", exact: true }).click();
	await page.context().route("https://example.invalid/document", (route) => route.fulfill({ contentType: "text/html", body: "<p>External page</p>" }));
	const opened = page.waitForEvent("popup");
	await reply.getByRole("link", { name: "网站", exact: true }).click();
	const external = await opened;
	await expect(external).toHaveURL("https://example.invalid/document");
	await external.close();
	expect(page.url()).toBe(url);
});
