import { test, expect } from "@playwright/test";
import type { HistoryEntry, ChatMessage } from "../../../../../../src/protocol/messages.ts";
import { sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";
import { replayTranscript, scrollSnapshot } from "../../../../helpers/transcript-live-fixture.ts";
import { assistant, call, result, source, text, user } from "../../../../../helpers/transcript-fixtures.ts";

test("从会话树定位到中断的工具时展开过程并聚焦对应消息", async ({ page }, info) => {
	test.skip(info.project.name !== "desktop");
	const { messages } = source({ messages: [user, assistant([text("先检查入口"), call]), result,
		assistant([{ ...call, id: "read-2", arguments: { path: "config.ts" } }], "aborted")] });
	const entries = messages.map((message, index): HistoryEntry => ({
		type: "message", id: `entry-${index}`, parentId: index ? `entry-${index - 1}` : null, label: undefined,
		timestamp: new Date(index).toISOString(), messages: [message],
	}));
	const channel = await replayTranscript(page, { ...sessionSnapshot(), entries, leafId: "entry-3", contextEntryIds: entries.map(entry => entry.id) });
	try {
		const reader = page.locator(".transcript");
		await expect(reader.getByRole("button", { name: /^本轮过程/ })).toHaveAttribute("aria-expanded", "false");
		await page.getByRole("button", { name: "定位消息 entry-3" }).press("Enter");
		await expect(reader.getByRole("button", { name: /^读取.*config\.ts/ })).toBeInViewport();
		await expect(reader.locator(".transcript-row").last()).toBeFocused();
	} finally { channel.close(); }
});

test("停止并发工具后立即重新展开过程，工具组收起且仍能用键盘展开", async ({ page }) => {
	const snapshot = scrollSnapshot(0);
	const message = assistant([text("检查项目文件"), call, { ...call, id: "read-2", arguments: { path: "config.ts" } }], "pending");
	const channel = await replayTranscript(page, { ...snapshot, streamingMessage: message });
	try {
		const reader = page.locator(".transcript");
		const process = reader.getByRole("button", { name: /^本轮过程/ });
		const activity = reader.getByRole("button", { name: /^思考与工具/ });
		const last = reader.getByRole("button", { name: /^读取.*config\.ts/ });
		await expect(last).toBeVisible();
		const stopped: HistoryEntry = {
			type: "message", id: "stop", parentId: snapshot.leafId, label: undefined,
			timestamp: new Date(message.timestamp).toISOString(), messages: [{ ...message, stopReason: "aborted" }],
		};
		channel.accept({ type: "snapshot", value: { ...sessionSnapshot(), entries: [...snapshot.entries, stopped],
			leafId: stopped.id, contextEntryIds: [...snapshot.contextEntryIds, stopped.id] } });
		await expect(process).toHaveAttribute("aria-expanded", "false");
		await process.press("Enter");
		await expect(activity).toHaveAttribute("aria-expanded", "false");
		await expect(last).toBeHidden();
		await activity.press("Enter");
		await expect(last).toBeVisible();
		await expect(activity).toBeFocused();
	} finally { channel.close(); }
});

test("中断返回最新后保留位置，恢复后跟随流式内容", async ({ page }) => {
	const snapshot = scrollSnapshot(20);
	const channel = await replayTranscript(page, snapshot);
	try {
		const reader = page.locator(".transcript");
		const latest = page.getByRole("button", { name: "回到最新", exact: true });
		const distance = () => reader.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		await expect(reader.locator(".reply-answer").last()).toContainText("新内容");
		await reader.evaluate((element) => { element.scrollTop = 0; });
		await expect(latest).toBeVisible();
		await latest.click();
		await expect.poll(() => reader.evaluate((element) => element.scrollTop), { intervals: [10] }).toBeGreaterThan(20);
		await reader.dispatchEvent("pointerdown");
		await page.waitForTimeout(200);
		const stopped = await reader.evaluate((element) => element.scrollTop);
		expect(await distance()).toBeGreaterThan(200);
		await page.waitForTimeout(500);
		expect(await reader.evaluate((element) => element.scrollTop)).toBeCloseTo(stopped, 0);
		channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: false,
			value: { ...snapshot.streamingMessage, content: [{ type: "text", text: "暂停期间追加。\n\n".repeat(30) }] } });
		await expect(latest).toBeVisible();
		await page.waitForTimeout(200);
		expect(await reader.evaluate((element) => element.scrollTop)).toBeCloseTo(stopped, 0);
		await latest.click();
		await expect.poll(distance).toBeLessThan(3);
		channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: false,
			value: { ...snapshot.streamingMessage, content: [{ type: "text", text: "恢复后追加。\n\n".repeat(60) }] } });
		await expect(reader.locator(".reply-answer").last()).toContainText("恢复后追加");
		await expect.poll(distance).toBeLessThan(3);
	} finally { channel.close(); }
});

test("追加新轮次时保持置底，展开过程后暂停跟随", async ({ page }) => {
	const turns = 20;
	const snapshot = scrollSnapshot(turns);
	const channel = await replayTranscript(page, snapshot);
	try {
		const reader = page.locator(".transcript");
		const distance = () => reader.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		await expect(reader.locator(".reply-answer").last()).toContainText("新内容");
		await reader.evaluate((element) => { element.scrollTop = 0; });
		await page.getByRole("button", { name: "回到最新", exact: true }).click();
		await expect.poll(distance).toBeLessThan(3);
		const entries = [...snapshot.entries];
		for (const message of [
			{ ...snapshot.streamingMessage, stopReason: "stop" },
			{ role: "user", content: "追加一轮", timestamp: turns * 2 + 3 },
		] satisfies ChatMessage[]) entries.push({
			id: `entry-${entries.length}`, parentId: entries.at(-1)?.id ?? null,
			type: "message", timestamp: new Date(message.timestamp).toISOString(), messages: [message], label: undefined,
		});
		const streamingMessage = { ...assistant([
			{ type: "thinking", thinking: "检查滚动状态" }, { type: "text", text: "追加的新轮次" },
		], "pending"), timestamp: turns * 2 + 4 };
		channel.accept({ type: "snapshot", value: { ...snapshot, entries, leafId: entries.at(-1)?.id ?? null,
			contextEntryIds: entries.map((entry) => entry.id), streamingMessage } });
		await expect(reader.locator(".reply-answer").last()).toContainText("追加的新轮次");
		await expect.poll(distance).toBeLessThan(3);
		const process = reader.getByRole("button", { name: /^思考与工具/ }).last();
		await process.click();
		await expect(process).toHaveAttribute("aria-expanded", "true");
		await page.waitForTimeout(350);
		const top = await reader.evaluate((element) => element.scrollTop);
		channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: false,
			value: { ...streamingMessage, content: [
				{ type: "thinking", thinking: "检查滚动状态" }, { type: "text", text: "暂停后增长。\n\n".repeat(30) },
			] } });
		await expect(reader.locator(".reply-answer").last()).toContainText("暂停后增长");
		await page.waitForTimeout(200);
		expect(await reader.evaluate((element) => element.scrollTop)).toBeCloseTo(top, 0);
		expect(await distance()).toBeGreaterThan(200);
	} finally { channel.close(); }
});

test("命令输出和视口变化仍保持置底", async ({ page }) => {
	const entries = scrollSnapshot(20).entries.slice(0, -1);
	const snapshot = { ...sessionSnapshot(), entries, leafId: entries.at(-1)?.id ?? null, contextEntryIds: entries.map(entry => entry.id) };
	const channel = await replayTranscript(page, snapshot);
	try {
		const reader = page.locator(".transcript");
		const distance = () => reader.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		await expect(reader.locator(".reply-answer").last()).toContainText("回复-19");
		await reader.evaluate((element) => { element.scrollTop = 0; });
		await page.getByRole("button", { name: "回到最新", exact: true }).click();
		await expect.poll(distance).toBeLessThan(3);
		for (const lines of [5, 50]) {
			const bashOutput = Array.from({ length: lines }, (_, index) => `${index + 1}\n`).join("");
			channel.accept({ type: "snapshot", value: { ...snapshot, running: true, canChangeSession: false, bashCommand: "seq 50", bashOutput } });
			await expect(reader.getByLabel("输出", { exact: true })).toHaveText(bashOutput);
			await expect.poll(distance).toBeLessThan(3);
		}
		const viewport = page.viewportSize();
		if (!viewport) throw new Error("缺少视口尺寸");
		await page.setViewportSize({ ...viewport, height: viewport.height - 100 });
		await expect.poll(distance).toBeLessThan(3);
	} finally { channel.close(); }
});

test("收起会话信息后用键盘进入历史消息操作，往返滚动保留标签草稿", async ({ page }) => {
	const channel = await replayTranscript(page, scrollSnapshot(20));
	try {
		const reader = page.locator(".transcript");
		const first = reader.getByRole("article", { name: "消息 1", exact: true });
		const close = page.getByRole("button", { name: "收起会话信息" });
		if (await close.isVisible()) await close.click();
		await expect(reader.getByRole("button", { name: "编辑标签" }).last()).toBeInViewport();
		await page.getByRole("button", { name: "展开会话信息" }).press("Tab");
		await page.keyboard.press("Home");
		await page.keyboard.press("Enter");
		await expect(first.getByRole("button", { name: "复制", exact: true })).toBeFocused();
		await first.getByRole("button", { name: "编辑标签" }).click();
		const label = first.getByRole("textbox", { name: "分支标签" });
		await label.fill("待复查");
		await page.getByRole("button", { name: "回到最新" }).click();
		await expect(reader.getByText("新内容", { exact: true })).toBeInViewport();
		await first.scrollIntoViewIfNeeded();
		await expect(label).toHaveValue("待复查");
	} finally { channel.close(); }
});

test("预览历史分支时新回复会折叠通知，返回当前会话才显示回复", async ({ page }) => {
	const snapshot = scrollSnapshot(3);
	snapshot.entries.unshift({ id: "side", parentId: null, type: "message", timestamp: new Date(0).toISOString(), label: undefined,
		messages: [{ role: "user", content: "旁支消息", timestamp: 0 }] });
	const channel = await replayTranscript(page, { ...snapshot, streamingMessage: null });
	try {
		const reader = page.locator(".transcript");
		channel.accept({ type: "notices", value: [{ id: "notice", type: "info", text: "回复前的通知", anchor: snapshot.contextEntryIds.length }] });
		const open = page.getByRole("button", { name: "展开会话信息" });
		if (await open.isVisible()) await open.click();
		await page.getByRole("button", { name: "定位消息 side" }).click();
		await expect(reader.getByText("旁支消息")).toBeVisible();
		const notice = reader.getByRole("button", { name: /^通知/ });
		await expect(notice).toHaveAttribute("aria-expanded", "true");
		channel.accept({ type: "stream", sessionId: snapshot.sessionId, value: snapshot.streamingMessage, appendOnly: false });
		await expect(notice).toHaveAttribute("aria-expanded", "false");
		await expect(reader.getByText("新内容")).toBeHidden();
		await reader.getByRole("button", { name: "返回当前会话" }).click();
		await expect(reader.getByText("新内容")).toBeVisible();
	} finally { channel.close(); }
});

test("切回流式会话后保留阅读位置并继续接收回复", async ({ page }) => {
	const first = { ...scrollSnapshot(20), name: "历史会话" };
	const second = { ...scrollSnapshot(5), sessionId: "other-session", name: "另一会话", streamingMessage: null };
	const channel = await replayTranscript(page, first);
	try {
		const reader = page.locator(".transcript");
		await expect(reader.locator(".reply-answer").last()).toContainText("新内容");
		await reader.hover();
		await page.mouse.wheel(0, -900);
		await expect(page.getByRole("button", { name: "回到最新", exact: true })).toBeVisible();
		const top = await reader.evaluate((element) => element.scrollTop);
		channel.accept({ type: "selected", session: { id: second.sessionId, cwd: second.cwd, path: `${second.sessionId}.jsonl` } });
		channel.accept({ type: "snapshot", value: second });
		await expect(page.locator(".session-heading")).toContainText(second.name);
		channel.accept({ type: "selected", session: { id: first.sessionId, cwd: first.cwd, path: `${first.sessionId}.jsonl` } });
		channel.accept({ type: "snapshot", value: first });
		await expect(page.locator(".session-heading")).toContainText(first.name);
		channel.accept({ type: "stream", sessionId: first.sessionId, appendOnly: true,
			value: { ...first.streamingMessage, content: [text("新内容，返回后继续")] } });
		await expect(reader.locator(".reply-answer").last()).toContainText("返回后继续");
		await expect.poll(async () => Math.abs(await reader.evaluate((element) => element.scrollTop) - top)).toBeLessThan(3);
	} finally { channel.close(); }
});
