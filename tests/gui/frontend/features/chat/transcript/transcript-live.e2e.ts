import { test, expect } from "@playwright/test";
import { liveSnapshot, replayTranscript } from "../../../../helpers/transcript-live-fixture.ts";
import { assistant } from "../../../../../helpers/transcript-fixtures.ts";

test("长轮次流式更新时，正在阅读的文件保持展开、选区和滚动位置", async ({ page, context }) => {
	const snapshot = liveSnapshot();
	const channel = await replayTranscript(page, snapshot);
	try {
		const transcript = page.locator(".transcript");
		await transcript.getByRole("button", { name: /^思考与工具/ }).first().click();
		const summary = transcript.getByRole("button", { name: /^读取.*module-0\.ts/ });
		await summary.click();
		const label = "module-0.ts:1–60";
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		await transcript.getByRole("button", { name: `复制${label}`, exact: true }).click();
		const code = transcript.getByLabel(label, { exact: true });
		const text = await code.textContent();
		expect(text).toContain('export const value0 = { index: 0, text: "检查状态 0" };');
		expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('export const value0 = { index: 0, text: "检查状态 0" };');
		await code.evaluate((element) => {
			const range = document.createRange(); range.selectNodeContents(element);
			const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
		});
		const selected = await page.evaluate(() => window.getSelection()?.toString());
		expect(selected).toContain("value0");
		const top = await transcript.evaluate((element) => element.scrollTop);
		channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: false, value: { ...assistant([{ type: "thinking", thinking: "新的进度" }], "pending"), timestamp: 1000 } });
		await expect(transcript.locator(".thinking-content").last()).toContainText("新的进度");
		expect(await transcript.evaluate((element) => element.scrollTop)).toBeCloseTo(top, 0);
		expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selected);
		await expect(summary).toHaveAttribute("aria-expanded", "true");
	} finally { channel.close(); }
});

test("放大字号仍可用键盘展开文件详情，不超出阅读区域", async ({ page }) => {
	const channel = await replayTranscript(page, liveSnapshot());
	try {
		await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
		const transcript = page.locator(".transcript");
		await transcript.getByRole("button", { name: /^思考与工具/ }).first().click();
		const summary = transcript.getByRole("button", { name: /^读取.*module-0\.ts/ });
		await summary.press("Enter");
		await expect(summary).toBeFocused();
		await expect(summary).toHaveAttribute("aria-expanded", "true");
		await expect(transcript.getByLabel("module-0.ts:1–60", { exact: true })).toBeVisible();
		expect(await transcript.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await transcript.evaluate((element) => element.clientWidth));
	} finally { channel.close(); }
});
