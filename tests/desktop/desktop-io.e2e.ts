import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { test, expect, sendPrompt } from "./desktop-fixture.ts";

test.beforeEach(async ({ workspace: { cwd } }) => {
	await writeFile(path.join(cwd, "pixel.png"), createCanvas(2, 2).toBuffer("image/png"));
	await copyFile("tests/harness/tools/files/fixtures/read/two-page.pdf", path.join(cwd, "document.pdf"));
});

test("从工作区预览图片和 PDF，使用随包的 PDF worker", async ({ gui: { page } }) => {
	await page.getByRole("treeitem", { name: "pixel.png", exact: true }).click();
	await expect(page.locator(".file-preview-image")).toHaveJSProperty("naturalWidth", 2);
	await page.getByRole("treeitem", { name: "document.pdf", exact: true }).click();
	await expect(page.getByLabel("第 1 页", { exact: true }).locator(".pdf-text-layer")).toContainText("Page one");
	expect(page.workers().some((worker) => worker.url().endsWith("/pdf/pdf.worker.mjs"))).toBe(true);
});

test("原生保存和外链通过限定桥接执行，渲染进程没有 Node 权限", async ({ gui: { app, page }, workspace: { cwd } }) => {
	const exported = path.join(cwd, "export.html");
	await app.evaluate(({ dialog, shell }, filePath) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath });
		shell.openExternal = async (url) => { process.env.OPI_TEST_EXTERNAL_URL = url; };
	}, exported);
	await sendPrompt(page, "!printf desktop-export");
	await expect(page.getByLabel("输出", { exact: true }).last()).toContainText("desktop-export");
	await page.getByRole("button", { name: "会话操作", exact: true }).click();
	await page.getByRole("menuitem", { name: "导出 HTML", exact: true }).click();
	await expect(async () => expect(await readFile(exported, "utf8")).toContain("session-data")).toPass();
	await page.evaluate(async () => {
		if (!window.opi) throw new Error("缺少桌面连接");
		await window.opi.openExternal("https://example.com/oauth");
	});
	expect(await app.evaluate(() => process.env.OPI_TEST_EXTERNAL_URL)).toBe("https://example.com/oauth");
	expect(await page.evaluate(() => typeof (globalThis as Record<string, unknown>)["require"])).toBe("undefined");
});
