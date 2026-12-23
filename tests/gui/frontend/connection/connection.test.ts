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
	const sent: { kind: string; channel?: number }[] = [];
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
	function open() {
		const status = vi.fn(), event = vi.fn();
		const connection = connectGui(status, event);
		const channel = sent.at(-1)?.channel;
		const receive = (message: unknown) => bridge.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ channel, message }) }));
		const frame = (id: number, events: unknown[]) => receive({ kind: "delivery", value: { kind: "frame", id, events } });
		function ready() {
			receive({ kind: "ready" });
			frame(1, [{ type: "client", id: "client", serverId: "engine" }, { type: "snapshot", value: { sessionId: "s1", running: false } }]);
			expect(status).toHaveBeenLastCalledWith("connecting");
			paint();
		}
		return { connection, status, event, receive, frame, ready };
	}
	return { ...open(), open, sent, network, document, paint: () => paint() };
}

it("Android 等待引擎就绪，按 ID 关联请求，绘制后确认独立帧，不使用网络", async () => {
	const { connection, status, event, receive, sent, network, document, paint, ready } = androidPage();
	const query = { query: "workspaceFiles", cwd: "/workspace", path: "" } as const;
	try {
		expect(status).toHaveBeenLastCalledWith("connecting");
		await expect(connection.query(query, null)).rejects.toThrow("连接");
		expect(sent).toEqual([{ kind: "connect", channel: expect.any(Number) }]);
		ready();
		expect(status).toHaveBeenLastCalledWith("connected");
		expect(sent.slice(1)).toEqual([{ kind: "subscribe" }, { kind: "attention", value: { focused: true, destination: null } }, { kind: "ack", id: 1 }]);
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
		for (let id = 2; id <= 6; id++) {
			const events = [{ type: "patch", sessionId: "s1", value: { running: id % 2 === 0 } }];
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

it("Android 通道就绪但尚未收到首帧时不能提交操作", async () => {
	const page = androidPage();
	try {
		page.receive({ kind: "ready" });
		const request = page.connection.send({ action: "new" }, "s1");
		page.receive({ kind: "disconnected", message: "引擎进程已退出" });
		await expect(request).rejects.toThrow("连接尚未恢复");
		expect(page.sent.map(command => command.kind)).toEqual(["connect", "subscribe", "attention"]);
	} finally { page.connection.close(); }
});

it("Android 引擎退出时结束操作和查询，手动重连不重发旧请求", async () => {
	const page = androidPage();
	page.ready();
	const action = page.connection.send({ action: "new" }, "s1");
	const query = page.connection.query({ query: "lastReply" }, "s1");
	page.frame(2, [{ type: "patch", sessionId: "s1", value: { running: true } }]);
	page.receive({ kind: "disconnected", message: "引擎进程已退出" });
	page.paint();
	await expect(action).rejects.toThrow("可能已执行");
	await expect(query).rejects.toThrow("查询连接中断");
	expect(page.status).toHaveBeenLastCalledWith("disconnected", expect.stringMatching(/引擎进程已退出.*可能已执行/));
	expect(page.sent).not.toContainEqual({ kind: "ack", id: 2 });
	page.connection.close();
	const next = page.open();
	try {
		next.ready();
		expect(page.sent.filter(command => command.kind === "action" || command.kind === "query")).toHaveLength(2);
		const request = next.connection.query({ query: "lastReply" }, "s1");
		next.receive({ kind: "result", id: 1, value: "新回复" });
		expect(await request).toBe("新回复");
		expect(page.network).not.toHaveBeenCalled();
	} finally { next.connection.close(); }
});

it("Android 重新绑定同一消息桥时忽略旧握手、断开、补丁和同 ID 响应", async () => {
	const page = androidPage();
	page.ready();
	const old = page.connection.query({ query: "lastReply" }, "s1");
	page.connection.close();
	await expect(old).rejects.toThrow("查询连接中断");
	const next = page.open();
	try {
		page.receive({ kind: "ready" });
		page.receive({ kind: "disconnected", message: "旧连接已关闭" });
		expect(next.status).toHaveBeenLastCalledWith("connecting");
		next.ready();
		const request = next.connection.query({ query: "lastReply" }, "s1");
		page.receive({ kind: "result", id: 1, value: "旧回复" });
		page.frame(2, [{ type: "patch", sessionId: "s1", value: { running: true } }]);
		page.paint();
		next.receive({ kind: "result", id: 1, value: "新回复" });
		expect(await request).toBe("新回复");
		expect(next.event).toHaveBeenCalledTimes(1);
		expect(page.sent.filter(command => command.kind === "ack")).toEqual([{ kind: "ack", id: 1 }, { kind: "ack", id: 1 }]);
	} finally { next.connection.close(); }
});
