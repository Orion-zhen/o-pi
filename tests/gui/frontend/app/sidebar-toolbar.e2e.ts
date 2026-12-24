import { expect, test, type Locator } from "@playwright/test";
import { usageReport } from "../../../helpers/report-fixtures.ts";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

async function expectRow(toolbar: Locator, count: number, minTarget = 0) {
	await expect.poll(() => toolbar.evaluate((row, { count, minTarget }) => {
		const bounds = row.getBoundingClientRect();
		const boxes = [...row.querySelectorAll("button")].map(button => button.getBoundingClientRect());
		return boxes.length === count && boxes.every((box, i) => box.width >= minTarget && box.height >= minTarget
			&& box.left >= (boxes[i - 1]?.right ?? bounds.left) && box.right <= bounds.right);
	}, { count, minTarget })).toBe(true);
}

test("左侧栏收窄先压缩按钮留白，再把用量和重载收到更多菜单", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	await page.setViewportSize({ width: 1600, height: 820 });
	const channel = await replayTranscript(page, sessionSnapshot());
	try {
		const toolbar = page.getByRole("toolbar", { name: "侧栏工具" });
		const settings = toolbar.getByRole("button", { name: "设置" });
		const width = () => settings.evaluate(button => button.clientWidth);
		const iconWidth = () => settings.locator("svg").evaluate(icon => icon.getBoundingClientRect().width);
		await expectRow(toolbar, 5);
		const regular = await width();
		const icon = await iconWidth();
		await page.setViewportSize({ width: 924, height: 778 });
		await expectRow(toolbar, 5);
		expect(await width()).toBeLessThan(regular);
		expect(await iconWidth()).toBeCloseTo(icon);
		const handle = page.getByRole("separator", { name: "调整左侧栏宽度" });
		for (let i = 0; i < 3; i++) await handle.press("ArrowLeft");
		await expectRow(toolbar, 4);
		const more = toolbar.getByRole("button", { name: "更多侧栏工具" });
		await toolbar.getByRole("button", { name: "模型" }).press("ArrowRight");
		await expect(more).toBeFocused();
		await more.press("Enter");
		await expect(page.getByRole("menuitem", { name: "用量情况" })).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(more).toBeFocused();
		await more.click();
		const sent = page.waitForRequest(request => request.url().endsWith("/api/action") && request.postData()?.includes('"action":"reload"') === true);
		await page.getByRole("menuitem", { name: "重载资源" }).click();
		await sent;
		await handle.press("Home");
		await expectRow(toolbar, 5);
		await expect(toolbar.getByRole("button", { name: "重载资源" })).toBeVisible();
	} finally { channel.close(); }
});

test.describe("触屏侧栏", () => {
	test.use({ hasTouch: true, isMobile: true });
	test("放大字号后保留触控热区，更多菜单可查用量并保留重载禁用状态", async ({ page }, info) => {
		test.skip(info.project.name !== "phone");
		const channel = await replayTranscript(page, { ...sessionSnapshot(), canChangeSession: false });
		try {
			await page.route("**/api/query", route => route.request().postData()?.includes('"query":"usage"') ? route.fulfill({ json: usageReport }) : route.fallback());
			await page.getByRole("button", { name: "菜单", exact: true }).tap();
			const toolbar = page.getByRole("toolbar", { name: "侧栏工具" });
			await expectRow(toolbar, 5, 44);
			await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
			await expectRow(toolbar, 3, 88);
			await toolbar.getByRole("button", { name: "更多侧栏工具" }).tap();
			await expect(page.getByRole("menuitem", { name: "模型" })).toBeEnabled();
			await expect(page.getByRole("menuitem", { name: "重载资源" })).toBeDisabled();
			await page.getByRole("menuitem", { name: "用量情况" }).tap();
			await expect(page.getByRole("region", { name: "DeepSeek", exact: true })).toBeVisible();
			await expect(toolbar).toHaveCount(0);
		} finally { channel.close(); }
	});
});
