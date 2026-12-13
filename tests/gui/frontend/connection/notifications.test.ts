import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { Attention } from "../../../../src/harness/integrations/attention.ts";
import type { GuiControl } from "../../../../src/gui/shared/protocol/connection.ts";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { assistant } from "../../../helpers/transcript-fixtures.ts";
import { GuiChannel } from "../../../../src/gui/backend/channel.ts";
import { connectGui } from "../../../../src/gui/frontend/connection/connection.ts";
import { notificationDestination, showBrowserNotification } from "../../../../src/gui/frontend/connection/notifications.ts";

const electron = vi.hoisted(() => ({ shown: vi.fn(), instances: [] as EventEmitter[] }));
vi.mock("electron", () => ({ BrowserWindow: class extends EventEmitter {
	isDestroyed() { return false; }
	flashFrame = vi.fn();
	isFocused() { return true; }
	isVisible() { return true; }
	isMinimized() { return false; }
}, Notification: class extends EventEmitter {
	static isSupported() { return true; }
	constructor(readonly options: unknown) { super(); electron.instances.push(this); }
	show() { electron.shown(this.options); }
} }));
import { showDesktopNotification, trackDesktopAttention } from "../../../../src/desktop/native/notifications.ts";
import { BrowserWindow } from "electron";

const value: Attention = { kind: "completed", silent: true, sessionId: "background", name: undefined, firstMessage: "检查后台任务" };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); electron.instances.length = 0; electron.shown.mockReset(); });

it("Web 后台页面暂停绘制、发送窗口已满时，通知仍立即到达", async () => {
	let receive: ((event: { data: string }) => void) | undefined;
	let draw: FrameRequestCallback | undefined;
	const channel = new GuiChannel((delivery) => receive?.({ data: JSON.stringify(delivery) }));
	function send(data: string) {
		const control = JSON.parse(data) as GuiControl;
		if (control.kind === "ack") channel.acknowledge(control.id);
	}
	vi.stubGlobal("WebSocket", class {
		static OPEN = 1;
		readyState = 1;
		set onmessage(listener: NonNullable<typeof receive>) { receive = listener; }
		send = send;
		close() {}
	});
	vi.stubGlobal("window", new EventTarget());
	vi.stubGlobal("document", new EventTarget());
	vi.stubGlobal("location", new URL("https://opi.test/"));
	vi.stubGlobal("sessionStorage", { getItem: () => null });
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { draw = callback; return 1; });
	vi.stubGlobal("cancelAnimationFrame", vi.fn());
	const listener = vi.fn();
	const connection = connectGui(vi.fn(), listener);
	try {
		const snapshot = { ...sessionSnapshot(), running: true, streaming: true };
		channel.accept({ type: "snapshot", value: snapshot });
		for (const text of ["正", "正在", "正在读", "正在读取", "正在读取文件"]) {
			await Promise.resolve();
			channel.accept({ type: "stream", sessionId: snapshot.sessionId, appendOnly: true,
				value: assistant([{ type: "text", text }], "pending") });
		}
		channel.accept({ type: "notification", value });
		expect(listener).toHaveBeenCalledExactlyOnceWith({ type: "notification", value });
		draw?.(0);
		await Promise.resolve();
		draw?.(1);
		expect(listener.mock.calls.at(-1)?.[0]).toMatchObject({
			type: "snapshot", value: { streamingMessage: { content: [{ text: "正在读取文件" }] } },
		});
	} finally { connection.close(); channel.close(); }
});

it("浏览器通知使用首条消息摘要，点击定位会话，撤销权限后停止发送", () => {
	const shown = vi.fn();
	const close = vi.fn();
	let click: (() => void) | undefined;
	class BrowserNotification {
		static permission = "granted";
		constructor(title: string, options: NotificationOptions) { shown(title, options); }
		close = close;
		set onclick(value: () => void) { click = value; }
	}
	const focus = vi.fn();
	vi.stubGlobal("Notification", BrowserNotification);
	vi.stubGlobal("window", { isSecureContext: true, Notification: BrowserNotification, focus });
	vi.stubGlobal("localStorage", { getItem: () => "browser-id" });
	const open = vi.fn();
	expect(notificationDestination()).toBe("web:browser-id");
	showBrowserNotification({ ...value, firstMessage: "首条\n 消息" }, open);
	expect(shown).toHaveBeenCalledWith("OPi 任务完成", expect.objectContaining({ body: "首条 消息", silent: true }));
	click?.();
	expect(open).toHaveBeenCalledOnce();
	expect(focus).toHaveBeenCalledOnce();
	expect(close).toHaveBeenCalledOnce();
	BrowserNotification.permission = "denied";
	expect(notificationDestination()).toBeNull();
	showBrowserNotification(value, open);
	expect(shown).toHaveBeenCalledOnce();
});

it.each([
	{ name: "会话  标题", firstMessage: "首条消息", body: "会话 标题" },
	{ name: undefined, firstMessage: " 首条\n 消息 ", body: "首条 消息" },
	{ name: undefined, firstMessage: "", body: "新会话" },
	{ name: "😀".repeat(80), firstMessage: "", body: "😀".repeat(80) },
	{ name: "😀".repeat(81), firstMessage: "", body: `${"😀".repeat(80)}…` },
])("完成通知展示会话标题、摘要或默认名，并按 Unicode 码点截断：$body", ({ name, firstMessage, body }) => {
	showDesktopNotification(new BrowserWindow(), { ...value, name, firstMessage }, "icon.png", vi.fn());
	expect(electron.shown).toHaveBeenCalledExactlyOnceWith({ title: "OPi 任务完成", body, silent: true, icon: "icon.png" });
});

it("Desktop 关注状态随原生窗口焦点、最小化和隐藏更新", () => {
	const window = new BrowserWindow();
	const focused = vi.spyOn(window, "isFocused");
	const visible = vi.spyOn(window, "isVisible");
	const minimized = vi.spyOn(window, "isMinimized");
	const report = vi.fn();
	const reportAttention = trackDesktopAttention(window, report);
	reportAttention();
	expect(report).toHaveBeenLastCalledWith({ focused: true, destination: "desktop" });
	focused.mockReturnValue(false);
	window.emit("blur");
	expect(report).toHaveBeenLastCalledWith({ focused: false, destination: "desktop" });
	focused.mockReturnValue(true);
	window.emit("focus");
	expect(report).toHaveBeenLastCalledWith({ focused: true, destination: "desktop" });
	minimized.mockReturnValue(true);
	window.emit("minimize");
	expect(report).toHaveBeenLastCalledWith({ focused: false, destination: "desktop" });
	minimized.mockReturnValue(false);
	window.emit("restore");
	expect(report).toHaveBeenLastCalledWith({ focused: true, destination: "desktop" });
	visible.mockReturnValue(false);
	window.emit("hide");
	expect(report).toHaveBeenLastCalledWith({ focused: false, destination: "desktop" });
});

it("后台任务完成不闪烁，审批请求提醒窗口，回到前台后不再闪烁", () => {
	const window = new BrowserWindow();
	const focused = vi.spyOn(window, "isFocused").mockReturnValue(false);
	const approval: Attention = { ...value, kind: "approval", silent: false, toolName: "bash" };
	showDesktopNotification(window, value, "icon.png", vi.fn());
	expect(window.flashFrame).not.toHaveBeenCalled();
	showDesktopNotification(window, approval, "icon.png", vi.fn());
	expect(window.flashFrame).toHaveBeenCalledExactlyOnceWith(true);
	focused.mockReturnValue(true);
	showDesktopNotification(window, approval, "icon.png", vi.fn());
	expect(window.flashFrame).toHaveBeenCalledOnce();
});

it("Electron 通知优先使用会话名并展示审批工具，点击定位会话，系统拒绝不影响后续通知", () => {
	const open = vi.fn();
	const window = new BrowserWindow();
	showDesktopNotification(window, { ...value, name: "检查文件", kind: "approval", silent: false, toolName: "bash" }, "icon.png", open);
	expect(electron.shown).toHaveBeenCalledWith({ title: "OPi 需要审批", body: "检查文件\nbash 请求执行权限", silent: false, icon: "icon.png" });
	electron.instances[0]?.emit("click");
	expect(open).toHaveBeenCalledOnce();
	electron.shown.mockImplementationOnce(() => { throw new Error("backend unavailable"); });
	expect(() => showDesktopNotification(window, value, "icon.png", open)).not.toThrow();
	showDesktopNotification(window, value, "icon.png", open);
	expect(electron.shown).toHaveBeenLastCalledWith({ title: "OPi 任务完成", body: "检查后台任务", silent: true, icon: "icon.png" });
	electron.instances[2]?.emit("close");
});
