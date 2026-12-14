import { test, expect } from "@playwright/test";
import type { HistoryEntry, ChatMessage } from "../../../../../../src/protocol/messages.ts";
import { sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../../../helpers/transcript-live-fixture.ts";
import { assistant, call, result, source, text, user } from "../../../../../helpers/transcript-fixtures.ts";

function scrollSnapshot(turns: number) {
	const entries: HistoryEntry[] = [];
	const append = (message: ChatMessage & { timestamp: number }) => entries.push({
		id: `entry-${entries.length}`, parentId: entries.at(-1)?.id ?? null,
		type: "message", timestamp: new Date(message.timestamp).toISOString(), messages: [message], label: undefined,
	});
	for (let index = 0; index < turns; index++) {
		append({ role: "user", content: `问题-${index}`, timestamp: index * 2 + 1 });
		append({ ...assistant([{ type: "text", text: `回复-${index}\n\n` + "检查状态与组件边界。\n\n".repeat(4) }], "stop"), timestamp: index * 2 + 2 });
	}
	append({ role: "user", content: "继续输出", timestamp: turns * 2 + 1 });
	return { ...sessionSnapshot(), streaming: true, running: true, canChangeSession: false,
		entries, contextEntryIds: entries.map((entry) => entry.id), leafId: entries.at(-1)?.id ?? null,
		streamingMessage: { ...assistant([{ type: "text", text: "新内容" }], "pending"), timestamp: turns * 2 + 2 } };
}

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
		const process = reader.locator(".assistant-reply").last().locator(".reply-process");
		await process.locator(":scope > .disclosure-trigger").click();
		await expect(process).toHaveAttribute("data-state", "open");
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
	const snapshot = scrollSnapshot(20);
	const channel = await replayTranscript(page, snapshot);
	try {
		const reader = page.locator(".transcript");
		const distance = () => reader.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		await expect(reader.locator(".reply-answer").last()).toContainText("新内容");
		await reader.evaluate((element) => { element.scrollTop = 0; });
		await page.getByRole("button", { name: "回到最新", exact: true }).click();
		await expect.poll(distance).toBeLessThan(3);
		for (const lines of [5, 50]) {
			channel.accept({ type: "snapshot", value: { ...snapshot, bashCommand: "echo 命令输出", bashOutput: "命令输出\n".repeat(lines) } });
			await expect(reader.locator(".message.bashExecution")).toContainText("命令输出");
			await expect.poll(distance).toBeLessThan(3);
		}
		const viewport = page.viewportSize();
		if (!viewport) throw new Error("缺少视口尺寸");
		await page.setViewportSize({ ...viewport, height: viewport.height - 100 });
		await expect.poll(distance).toBeLessThan(3);
	} finally { channel.close(); }
});

test("切换会话后恢复阅读位置", async ({ page }) => {
	const first = { ...scrollSnapshot(20), name: "历史会话" };
	const second = { ...scrollSnapshot(5), sessionId: "other-session", name: "另一会话" };
	const channel = await replayTranscript(page, first);
	try {
		const reader = page.locator(".transcript");
		await expect(reader.locator(".reply-answer").last()).toContainText("新内容");
		await reader.dispatchEvent("pointerdown");
		await reader.evaluate((element) => { element.scrollTop = element.scrollHeight - element.clientHeight - 900; });
		await expect(page.getByRole("button", { name: "回到最新", exact: true })).toBeVisible();
		await page.waitForTimeout(200);
		const top = await reader.evaluate((element) => element.scrollTop);
		channel.accept({ type: "selected", session: { id: second.sessionId, cwd: second.cwd, path: `${second.sessionId}.jsonl` } });
		channel.accept({ type: "snapshot", value: second });
		await expect(page.locator(".session-heading")).toContainText(second.name);
		channel.accept({ type: "selected", session: { id: first.sessionId, cwd: first.cwd, path: `${first.sessionId}.jsonl` } });
		channel.accept({ type: "snapshot", value: first });
		await expect(page.locator(".session-heading")).toContainText(first.name);
		await expect.poll(async () => Math.abs(await reader.evaluate((element) => element.scrollTop) - top)).toBeLessThan(3);
	} finally { channel.close(); }
});
