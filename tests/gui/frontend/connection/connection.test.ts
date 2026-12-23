import { afterEach, expect, it, vi } from "vitest";
import type { GuiControl } from "../../../../src/gui/shared/protocol/connection.ts";
import { connectGui } from "../../../../src/gui/frontend/connection/connection.ts";
import { NOTIFICATION_PERMISSION_CHANGED } from "../../../../src/gui/frontend/connection/notifications.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("关注状态通过当前 WebSocket 按序发送，重连重新上报，关闭释放页面监听", async () => {
	vi.useFakeTimers();
	const sockets: Socket[] = [];
	class Socket {
		static OPEN = 1;
		readyState = 0;
		onopen: (() => void) | undefined;
		onclose: ((event: Pick<CloseEvent, "code">) => void) | undefined;
		readonly sent: GuiControl[] = [];
		constructor() { sockets.push(this); }
		open() { this.readyState = Socket.OPEN; this.onopen?.(); }
		send(data: string) { this.sent.push(JSON.parse(data) as GuiControl); }
		close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
	}
	const permission = { permission: "granted" };
	const page = Object.assign(new EventTarget(), { isSecureContext: true, Notification: permission });
	const document = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: vi.fn(() => true) });
	vi.stubGlobal("window", page);
	vi.stubGlobal("document", document);
	vi.stubGlobal("Notification", permission);
	vi.stubGlobal("WebSocket", Socket);
	vi.stubGlobal("location", new URL("https://opi.test/"));
	vi.stubGlobal("sessionStorage", { getItem: () => null });
	vi.stubGlobal("localStorage", { getItem: () => "browser" });
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const status = vi.fn();
	const connection = connectGui(status, vi.fn());
	const first = sockets[0];
	if (!first) throw new Error("缺少 WebSocket");
	try {
		expect(first.sent).toEqual([]);
		first.open();
		expect(first.sent).toEqual([{ kind: "attention", value: { focused: true, destination: "web:browser" } }]);
		document.hasFocus.mockReturnValue(false);
		page.dispatchEvent(new Event("blur"));
		document.hasFocus.mockReturnValue(true);
		page.dispatchEvent(new Event("focus"));
		expect(first.sent.slice(1)).toEqual([
			{ kind: "attention", value: { focused: false, destination: "web:browser" } },
			{ kind: "attention", value: { focused: true, destination: "web:browser" } },
		]);
		await connection.send({ action: "observe", visible: true, report: "sessionStats" }, null);
		expect(first.sent.at(-1)).toEqual({ kind: "observe", visible: true, report: "sessionStats" });
		document.visibilityState = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		expect(first.sent.at(-1)).toMatchObject({ value: { focused: false } });
		permission.permission = "denied";
		page.dispatchEvent(new Event(NOTIFICATION_PERMISSION_CHANGED));
		expect(first.sent.at(-1)).toMatchObject({ value: { destination: null } });
		first.close();
		expect(status).toHaveBeenLastCalledWith("disconnected");
		const count = first.sent.length;
		permission.permission = "granted";
		page.dispatchEvent(new Event(NOTIFICATION_PERMISSION_CHANGED));
		expect(first.sent).toHaveLength(count);
		await vi.advanceTimersByTimeAsync(1000);
		const second = sockets[1];
		if (!second) throw new Error("缺少重连 WebSocket");
		second.open();
		expect(second.sent).toEqual([{ kind: "attention", value: { focused: false, destination: "web:browser" } }]);
		connection.close();
		const reads = document.hasFocus.mock.calls.length;
		document.visibilityState = "visible";
		page.dispatchEvent(new Event("focus"));
		document.dispatchEvent(new Event("visibilitychange"));
		expect(document.hasFocus).toHaveBeenCalledTimes(reads);
		expect(second.sent).toHaveLength(1);
		expect(fetch).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	} finally { connection.close(); }
});

function androidPage() {
	const sent: unknown[] = [];
	const bridge = Object.assign(new EventTarget(), { postMessage: (json: string) => sent.push(JSON.parse(json)) });
	const document = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => true });
	const network = vi.fn(() => { throw new Error("Android 不应走网络"); });
	vi.stubGlobal("window", Object.assign(new EventTarget(), { opiEngine: bridge }));
	vi.stubGlobal("document", document);
	vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal("WebSocket", network);
	vi.stubGlobal("fetch", network);
	let paint = () => {};
	vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { paint = callback; return 1; });
	vi.stubGlobal("cancelAnimationFrame", () => { paint = () => {}; });
	const receive = (message: unknown) => bridge.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
	const status = vi.fn(), event = vi.fn();
	const connection = connectGui(status, event);
	return { connection, status, event, receive, sent, network, document, paint: () => paint() };
}

it("Android 等待引擎就绪，按 ID 关联请求，绘制后确认独立帧，不使用网络", async () => {
	const { connection, status, event, receive, sent, network, document, paint } = androidPage();
	const query = { query: "workspaceFiles", cwd: "/workspace", path: "" } as const;
	try {
		expect(status).toHaveBeenLastCalledWith("connecting");
		await expect(connection.query(query, null)).rejects.toThrow("连接");
		expect(sent).toEqual([{ kind: "connect" }]);
		receive({ kind: "ready" });
		expect(status).toHaveBeenLastCalledWith("connected");
		expect(sent.slice(1)).toEqual([{ kind: "subscribe" }, { kind: "attention", value: { focused: true, destination: null } }]);
		const request = connection.send({ action: "new" }, "s1");
		const files = connection.query(query, null);
		expect(sent.slice(-2)).toEqual([
			{ kind: "action", id: 1, value: { sessionId: "s1", value: { action: "new" } } },
			{ kind: "query", id: 2, value: { sessionId: null, value: query } },
		]);
		receive({ kind: "result", id: 2, value: [] });
		expect(await files).toEqual([]);
		receive({ kind: "error", id: 1, message: "操作失败" });
		await expect(request).rejects.toThrow("操作失败");
		for (let id = 1; id <= 6; id++) {
			const events = id === 1 ? [{ type: "snapshot", value: { sessionId: "s1", running: false } }]
				: [{ type: "patch", sessionId: "s1", value: { running: id % 2 === 0 } }];
			receive({ kind: "delivery", value: { kind: "frame", id, events } });
			expect(sent.at(-1)).not.toEqual({ kind: "ack", id });
			paint();
			expect(sent.at(-1)).toEqual({ kind: "ack", id });
			expect(event).toHaveBeenLastCalledWith({ type: "snapshot", value: { sessionId: "s1", running: id % 2 === 0 } });
		}
		const notification = { kind: "notification", value: { kind: "completed", sessionId: "s1", silent: false, firstMessage: "测试" } };
		receive({ kind: "delivery", value: notification });
		expect(event).toHaveBeenLastCalledWith({ type: "notification", value: notification.value });
		document.visibilityState = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		await connection.send({ action: "observe", visible: false }, null);
		expect(sent.slice(-2)).toEqual([{ kind: "attention", value: { focused: false, destination: null } }, { kind: "observe", visible: false }]);
		connection.close();
		document.dispatchEvent(new Event("visibilitychange"));
		expect(sent.at(-1)).toEqual({ kind: "unsubscribe" });
		expect(network).not.toHaveBeenCalled();
	} finally { connection.close(); }
});

it("Android 引擎断开时报告错误并结束待处理请求", async () => {
	const { connection, status, event, receive, network } = androidPage();
	try {
		receive({ kind: "ready" });
		const request = connection.send({ action: "sessions" }, null);
		receive({ kind: "disconnected", message: "引擎进程已退出" });
		await expect(request).rejects.toThrow("可能已执行");
		expect(status).toHaveBeenLastCalledWith("disconnected");
		expect(event).toHaveBeenCalledWith({ type: "feedback", tone: "error", message: "引擎进程已退出" });
		expect(network).not.toHaveBeenCalled();
	} finally { connection.close(); }
});
