import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import type { ClientAction } from "../../../../src/protocol/actions.ts";
import { modelFixture, sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { replayTranscript } from "../../helpers/transcript-live-fixture.ts";

function snapshot() {
	const model = modelFixture();
	return { ...sessionSnapshot(), model, models: [model], modelScopeChanged: true };
}

test("错误通知去重并向下堆叠，查看完整错误时仍可编辑消息", async ({ page }) => {
	const channel = await replayTranscript(page, snapshot());
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("继续工作");
		const failure = "导出失败\nEACCES: permission denied, open '/workspace/report.md'";
		for (const message of [failure, failure, "无法打开链接"]) channel.accept({ type: "feedback", tone: "error", message });
		const toast = page.locator(".toast");
		await expect(toast).toHaveCount(2);
		const latest = toast.filter({ hasText: "无法打开链接" });
		const failed = toast.filter({ hasText: "导出失败" });
		await expect(failed.locator(".toast-message")).toBeHidden();
		await latest.hover();
		await expect(failed.locator(".toast-message")).toBeVisible();
		await expect(editor).toBeFocused();
		await failed.getByRole("button", { name: "展开详情", exact: true }).click();
		await expect(failed.locator("pre")).toHaveText(failure);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await editor.fill("查看详情时继续输入");
		await expect(editor).toBeFocused();
		await expect(failed.locator("pre")).toBeVisible();
		await failed.getByRole("button", { name: "关闭通知" }).click();
		await expect(failed).toHaveCount(0);
		await expect(latest).toBeVisible();
		await expect(toast.getByRole("button")).toHaveCount(1);
		await toast.getByRole("button", { name: "关闭通知" }).click();
		await expect(toast).toHaveCount(0);
	} finally { channel.close(); }
});

test("通知出现后，Android 返回键仍能关闭图片预览而不离开工作区", async ({ page }) => {
	const current = snapshot();
	const channel = await replayTranscript(page, current);
	try {
		await page.route("**/api/query", route => route.request().postDataJSON().value.query === "image"
			? route.fulfill({ json: createCanvas(100, 100).toBuffer("image/png").toString("base64") }) : route.fallback());
		channel.accept({ type: "snapshot", value: { ...current, leafId: "image", contextEntryIds: ["image"], entries: [{
			id: "image", parentId: null, type: "message", timestamp: new Date().toISOString(), label: undefined,
			messages: [{ role: "user", timestamp: 1, content: [{ type: "image", imageId: "img", mimeType: "image/png" }] }],
		}] } });
		const trigger = page.getByRole("button", { name: "查看大图：会话图片" });
		await trigger.click();
		const dialog = page.getByRole("dialog", { name: "图片预览" });
		await dialog.getByLabel("图片正文").focus();
		channel.accept({ type: "feedback", tone: "error", message: "导出失败" });
		await expect(page.locator(".toast")).toBeVisible();
		const leave = await page.evaluate(() => (document.activeElement || document).dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
		expect(leave).toBe(false);
		await expect(dialog).toBeHidden();
		await expect(trigger).toBeFocused();
	} finally { channel.close(); }
});

test("其他会话的 Toast 不抢焦点，关闭不跳转，点击主体打开对应会话", async ({ page }) => {
	const current = snapshot();
	const channel = await replayTranscript(page, current);
	const opened: string[] = [];
	await page.route("**/api/action", async (route) => {
		const { value } = route.request().postDataJSON() as { value: ClientAction };
		if (value.action !== "openSession" || !("id" in value)) return route.fallback();
		opened.push(value.id);
		channel.accept({ type: "selected", session: { id: value.id, cwd: current.cwd, path: `${value.id}.jsonl` } });
		channel.accept({ type: "snapshot", value: { ...current, sessionId: value.id } });
		if (value.navigationId !== undefined) channel.accept({ type: "navigationComplete", id: value.navigationId });
		await route.fulfill({ json: null });
	});
	const approval = { silent: false, kind: "approval", name: "修复登录", firstMessage: "", toolName: "write" } as const;
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("继续当前任务");
		const toast = page.locator(".toast");
		for (const id of ["b", "c"]) channel.accept({ type: "sessionAttention", value: { ...approval, sessionId: id } });
		await expect(toast).toHaveCount(2);
		await expect(editor).toBeFocused();
		await page.getByRole("button", { name: "关闭通知" }).last().click();
		await expect(toast).toHaveCount(1);
		expect(opened).toEqual([]);
		await expect(toast.locator(".toast-message")).toHaveText("「修复登录」需要审批：write");
		await toast.click({ position: { x: 5, y: 10 } });
		await expect(toast).toHaveCount(0);
		expect(opened).toEqual(["b"]);
	} finally { channel.close(); }
});

test("模型保存失败可查看和复制完整错误，重试成功后清除反馈", async ({ page }) => {
	const channel = await replayTranscript(page, snapshot());
	let saves = 0;
	const failure = "模型配置未保存\nEACCES: permission denied, open '/workspace/models.json'\n    at writeFile (node:fs/promises:1208:14)\n    at saveConfig (/app/settings.ts:42:3)";
	await page.route("**/api/action", async (route) => {
		const { value } = route.request().postDataJSON() as { value: ClientAction };
		if (value.action !== "persistModels") { await route.fallback(); return; }
		saves++;
		if (saves === 1) await route.fulfill({ status: 500, body: failure });
		else { channel.accept({ type: "snapshot", value: { ...snapshot(), modelScopeChanged: false } }); await route.fulfill({ json: null }); }
	});
	try {
		await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
		if (page.viewportSize()?.width === 390) await page.getByRole("button", { name: "菜单", exact: true }).click();
		await page.getByRole("button", { name: "模型", exact: true }).click();
		const panel = page.getByRole("dialog", { name: "模型", exact: true });
		await panel.getByRole("button", { name: "保存常用模型", exact: true }).click();
		await expect(panel.getByRole("alert")).toHaveText(failure);
		await expect(panel.getByRole("alert")).toBeInViewport();
		expect(await panel.getByRole("alert").evaluate((element) => element.clientHeight <= Number.parseFloat(getComputedStyle(element).lineHeight) * 3 + 1)).toBe(true);
		await panel.getByRole("button", { name: "查看详情", exact: true }).click();
		await expect(panel.locator(".feedback-detail-content pre")).toHaveText(failure);
		await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
			writeText: async (text: string) => { document.documentElement.dataset.copied = text; },
		} }));
		await panel.getByRole("button", { name: "复制原文", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-copied", failure);
		await expect(panel.getByRole("button", { name: "已复制", exact: true })).toBeVisible();
		await expect(page.locator(".toast")).toHaveCount(0);
		await panel.getByRole("button", { name: "保存常用模型", exact: true }).click();
		await expect(panel.getByRole("alert")).toHaveCount(0);
		await expect(panel).toContainText("已保存常用模型");
		await expect(page.locator(".toast")).toHaveCount(0);
		expect(saves).toBe(2);
	} finally { channel.close(); }
});

test("窄屏大字号下通知仍可关闭，截断内容可展开且不抢输入焦点", async ({ page }) => {
	const channel = await replayTranscript(page, snapshot());
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("继续工作");
		const message = "导出失败：EACCES: permission denied, open '/workspace/reports/monthly-usage-report.md'";
		channel.accept({ type: "feedback", tone: "error", message });
		const toast = page.locator(".toast");
		await expect(toast.locator(".toast-message")).toHaveText(message);
		await expect(editor).toBeFocused();
		if ((page.viewportSize()?.width ?? 0) >= 1024) {
			await expect(toast.getByRole("button", { name: "展开详情", exact: true })).toHaveCount(0);
			await page.getByRole("button", { name: "收起会话信息", exact: true }).click();
			await expect(toast).toBeInViewport({ ratio: 1 });
			await page.setViewportSize({ width: 390, height: 480 });
		}
		await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
		await expect(toast).toBeInViewport({ ratio: 1 });
		await expect(toast.getByRole("button", { name: "展开详情", exact: true })).toBeInViewport({ ratio: 1 });
		await expect(toast.getByRole("button", { name: "关闭通知" })).toBeInViewport();
		await toast.getByRole("button", { name: "展开详情", exact: true }).click();
		await expect(toast.locator("pre")).toHaveText(message);
		await page.keyboard.press("Escape");
		await expect(toast.getByRole("button", { name: "展开详情", exact: true })).toBeFocused();
		await toast.getByRole("button", { name: "关闭通知" }).click();
		await expect(toast).toHaveCount(0);
	} finally { channel.close(); }
});

test("导出成功通知自动消失，不打断消息编辑", async ({ page }) => {
	const channel = await replayTranscript(page, snapshot());
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("继续工作");
		await page.clock.install();
		channel.accept({ type: "feedback", tone: "success", message: "已导出 report.md" });
		const toast = page.locator(".toast");
		await expect(toast).toContainText("已导出 report.md");
		await expect(editor).toBeFocused();
		await toast.hover();
		await expect(toast.locator(".toast-countdown")).toHaveCSS("animation-play-state", "paused");
		await page.mouse.move(0, 0);
		await page.clock.fastForward(4000);
		await expect(toast).toHaveCount(0);
		await expect(editor).toHaveValue("继续工作");
	} finally { channel.close(); }
});

for (const colorScheme of ["dark", "light"] as const) test(`聊天通知恢复分组标题和完整彩色原文（${colorScheme}）`, async ({ page }) => {
	await page.emulateMedia({ colorScheme });
	const channel = await replayTranscript(page, snapshot());
	try {
		const warning = "Auto-title: The operation was aborted due to timeout";
		const error = "HTTP 401\ninvalid_api_key\n    at request (/app/provider.ts:42:3)\n    at retry (/app/retry.ts:12:3)";
		channel.accept({ type: "notices", value: [
			{ id: "title-timeout", anchor: 0, type: "warning", text: warning },
			{ id: "auth-error", anchor: 0, type: "error", text: error },
		] });
		const notices = page.locator(".notices");
		const trigger = notices.getByRole("button", { name: "通知 (2)", exact: true });
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(notices.locator("pre.warning")).toHaveText(warning);
		await expect(notices.locator("pre.error")).toHaveText(error);
		await expect(notices.locator("pre.error")).toHaveCSS("white-space", "pre-wrap");
		const colors = await notices.locator(".notices-header, pre").evaluateAll((elements) => elements.map((element) => getComputedStyle(element).color));
		expect(new Set(colors).size).toBe(3);
		await expect(notices.getByRole("button", { name: "清除通知", exact: true })).toBeVisible();
		await trigger.click();
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await expect(notices.locator("pre.error")).toBeHidden();
		await trigger.click();
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(notices.locator("pre.error")).toBeVisible();
		await expect(page.locator(".toast")).toHaveCount(0);
	} finally { channel.close(); }
});

for (const choice of ["Deny", null]) test(`审批悬浮窗${choice === null ? "取消" : "拒绝"}后恢复草稿和焦点`, async ({ page }) => {
	const channel = await replayTranscript(page, snapshot());
	const responses: ClientAction[] = [];
	await page.route("**/api/action", async (route) => {
		const { value } = route.request().postDataJSON() as { value: ClientAction };
		if (value.action !== "dialog") { await route.fallback(); return; }
		responses.push(value);
		channel.accept({ type: "dialogs", value: [] });
		await route.fulfill({ json: null });
	});
	try {
		const editor = page.getByRole("textbox", { name: "消息", exact: true });
		await editor.fill("保留草稿");
		channel.accept({ type: "dialogs", value: [{ id: "approval", kind: "shellApproval", stage: { kind: "choose" }, title: "执行 Bash 命令",
			options: [{ label: "允许一次", value: "Allow once" }, { label: "拒绝", value: "Deny" }], deadline: null,
			approval: { shell: "bash", cwd: "/fixture", command: "printf 'report' > output.txt", environment: [], items: [
				{ action: "write_redirect", kind: "path", target: "/fixture/output.txt", reason: "需要确认写入文件" },
			] },
		}] });
		const approval = page.getByRole("dialog", { name: "执行 Bash 命令", exact: true });
		await expect(approval).toBeVisible();
		await expect(approval.getByRole("figure", { name: "完整命令", exact: true })).toContainText("printf 'report' > output.txt");
		await expect(approval.getByRole("region", { name: "调用详情", exact: true })).toContainText("/fixture/output.txt");
		const deny = approval.getByRole("button", { name: "拒绝", exact: true });
		await deny.focus();
		await page.keyboard.press("Tab");
		expect(await approval.evaluate((element) => element.contains(document.activeElement))).toBe(true);
		if (choice === null) await page.keyboard.press("Escape");
		else await deny.click();
		await expect(approval).toHaveCount(0);
		await expect(editor).toHaveValue("保留草稿");
		await expect(editor).toBeFocused();
		expect(responses).toEqual([{ action: "dialog", id: "approval", value: choice }]);
	} finally { channel.close(); }
});
