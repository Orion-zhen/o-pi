import { expect, test, type Page } from "@playwright/test";
import { replayTranscript } from "../../../../helpers/transcript-live-fixture.ts";
import { modelFixture, sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";

async function compactRow(page: Page) {
	const more = page.getByRole("button", { name: "更多消息工具", exact: true });
	await expect(more).toBeInViewport({ ratio: 1 });
	await expect(page.getByRole("button", { name: /^工具：/ })).toBeInViewport({ ratio: 1 });
	await expect(page.getByRole("combobox", { name: "模型", exact: true })).toBeInViewport({ ratio: 1 });
	await expect(page.getByRole("combobox", { name: "思考级别", exact: true })).toBeInViewport({ ratio: 1 });
	await expect.poll(() => page.locator(".composer-bottom").evaluate(row => {
		const boxes = [...row.querySelectorAll("button")].map(button => button.getBoundingClientRect()).filter(box => box.width);
		return boxes.length === 6 && row.scrollWidth <= row.clientWidth
			&& boxes.every((box, i) => box.left >= (boxes[i - 1]?.right ?? row.getBoundingClientRect().left))
			&& Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom));
	})).toBe(true);
}

test("收窄对话宽度后长模型名不挤走常用操作，更多工具可用键盘访问", async ({ page }) => {
	const model = modelFixture({ name: "超长模型名".repeat(40) });
	const channel = await replayTranscript(page, {
		...sessionSnapshot(), model, models: [model], codexSpeed: "ultrafast", inputHistory: ["历史草稿"],
	});
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("保留草稿");
		await page.locator(".composer").evaluate(element => element.style.setProperty("--conversation-width", "24em"));
		await compactRow(page);
		await expect(editor).toBeFocused();
		await editor.press("Tab");
		await expect(page.getByRole("button", { name: "附件", exact: true })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.getByRole("combobox", { name: "模型", exact: true })).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.getByRole("combobox", { name: "思考级别", exact: true })).toBeFocused();
		await page.keyboard.press("Tab");
		const more = page.getByRole("button", { name: "更多消息工具" });
		await expect(more).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("button", { name: "输入历史" })).toBeFocused();
		await expect(page.getByRole("button", { name: /^当前：Steering/ })).toBeEnabled();
		await expect(page.getByRole("button", { name: /^上下文占用/ })).toBeEnabled();
		await expect(page.getByRole("combobox", { name: "模型速度：ultrafast" })).toBeEnabled();
		await page.keyboard.press("Escape");
		await expect(more).toBeFocused();
		await expect(editor).toHaveValue("保留草稿");
	} finally { channel.close(); }
});

test("紧凑输入器的两端操作与底角同心，弹射距离按可见圆而非热区计算", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 720 });
	const model = modelFixture();
	const channel = await replayTranscript(page, { ...sessionSnapshot(), model, models: [model] });
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("弹射发送");
		await compactRow(page);
		const send = page.getByRole("button", { name: "发送", exact: true });
		await send.hover();
		const bounds = await send.evaluate(button => {
			const card = button.closest(".composer-card");
			const clip = card?.querySelector(".composer-actions button")?.getBoundingClientRect();
			if (!card || !clip) throw new Error("缺少输入器或附件按钮");
			const box = card.getBoundingClientRect();
			const target = button.getBoundingClientRect();
			const x = target.left + target.width / 2, y = target.top + target.height / 2;
			return { x, y, size: Math.min(target.width, target.height), radius: parseFloat(getComputedStyle(card).borderBottomRightRadius),
				insets: [box.right - x, box.bottom - y, clip.left + clip.width / 2 - box.left, box.bottom - clip.top - clip.height / 2] };
		});
		for (const inset of bounds.insets) expect(inset).toBeCloseTo(bounds.radius, 0);
		expect(bounds.size).toBeGreaterThanOrEqual(44);
		await page.mouse.down();
		await page.mouse.move(bounds.x - bounds.size, bounds.y, { steps: 8 });
		await page.mouse.up();
		await expect(editor).toHaveValue("");
	} finally { channel.close(); }
});

test("短窗口内队列可展开，补全和多行草稿保留编辑区与发送停止操作", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 320 });
	const model = modelFixture();
	const channel = await replayTranscript(page, {
		...sessionSnapshot(), model, models: [model], running: true, canChangeSession: false,
		commands: [{ name: "note", description: "记录" }],
		queue: { steering: [{ id: 1, text: "待发送内容\n".repeat(50) }], followUp: [] },
	});
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await compactRow(page);
		await expect(editor).toHaveAttribute("placeholder", "输入消息…");
		const queue = page.getByRole("button", { name: /^待发送消息/ });
		await expect(queue).toHaveAttribute("aria-expanded", "false");
		await queue.click();
		await expect(page.getByRole("list", { name: "待发送消息" })).toBeVisible();
		await expect(page.getByRole("button", { name: "停止", exact: true })).toBeInViewport({ ratio: 1 });
		await editor.fill("/n");
		await editor.press("Tab");
		await expect(page.getByRole("button", { name: /^\/note / })).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(editor).toBeFocused();
		await editor.fill("多行草稿\n".repeat(50));
		await expect.poll(() => editor.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
		await expect(editor).toBeInViewport({ ratio: 1 });
		await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport({ ratio: 1 });
	} finally { channel.close(); }
});
