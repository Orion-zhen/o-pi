import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { test, expect } from "../../../helpers/fixture.ts";
import { assistant, call, result } from "../../../../helpers/transcript-fixtures.ts";

test.beforeEach(async ({ workspace: { cwd, agentDir } }) => {
	await writeFile(path.join(agentDir, "configs", "gui.jsonc"), JSON.stringify({ theme: "dark", font_sizes: { chat: 18 } }));
	const manager = SessionManager.create(cwd, path.join(agentDir, "sessions", path.basename(cwd)));
	manager.appendSessionInfo("导出测试");
	const user = manager.appendMessage({ role: "user", timestamp: 1, content: [
		{ type: "text", text: "查看结果" },
		{ type: "image", mimeType: "image/png", data: createCanvas(2, 2).toBuffer("image/png").toString("base64") },
	] }).id;
	manager.appendMessage(assistant([call]));
	manager.appendMessage({ ...result, content: [{ type: "text", text: "x".repeat(70_000) + "完整结果" }] });
	manager.appendMessage(assistant([{ type: "text", text: "旧分支回复\n\n```mermaid\ngraph LR\nA-->B\n```" }], "stop"));
	manager.branch(user);
	manager.appendMessage(assistant([{ type: "text", text: "新分支回复 $x^2$" }], "stop"));
});

test("离线 HTML 沿用聊天外观并可浏览分支、图片和长工具结果", async ({ gui: { page }, workspace: { cwd } }, info) => {
	if (info.project.name === "phone") await page.getByRole("button", { name: "菜单", exact: true }).click();
	await page.getByRole("button", { name: "导出测试", exact: true }).click();
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "会话操作", exact: true }).click();
	await page.getByRole("menuitem", { name: "导出 HTML", exact: true }).click();
	const file = path.join(cwd, "会话.html");
	await (await download).saveAs(file);
	await page.context().setOffline(true);
	await page.goto(pathToFileURL(file).href);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await expect(page.locator(".message.user")).toHaveCSS("font-size", "18px");
	await expect(page.locator(".reply-answer")).toContainText("新分支回复");
	await expect(page.locator(".math-formula svg")).toBeVisible();
	await page.getByRole("button", { name: "查看大图：会话图片" }).click();
	await expect(page.getByRole("dialog", { name: "图片预览" })).toBeVisible();
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "会话树", exact: true }).click();
	const jsonl = page.waitForEvent("download");
	await page.getByRole("button", { name: "下载完整会话 JSONL" }).click();
	const history = await readFile(await (await jsonl).path(), "utf8");
	expect(history).toContain("旧分支回复");
	expect(history).toContain("新分支回复");
	await page.locator(".tree-jump").filter({ hasText: "旧分支回复" }).click();
	await expect(page.locator(".reply-answer")).toContainText("旧分支回复");
	await expect(page.getByRole("img", { name: "Mermaid 图表" })).toBeVisible();
	await page.locator(".reply-activity > .disclosure-trigger").click();
	await page.locator(".activity-summary").click();
	await expect(page.locator(".activity-body")).toContainText("完整结果");
	await page.getByRole("button", { name: "返回导出分支" }).click();
	await expect(page.locator(".reply-answer")).toContainText("新分支回复");
});
