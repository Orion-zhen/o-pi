import { afterEach, expect, it, vi } from "vitest";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import type { GuiControl } from "../../../../src/gui/shared/protocol/connection.ts";
import { connectGui } from "../../../../src/gui/frontend/connection/connection.ts";
import { NOTIFICATION_PERMISSION_CHANGED } from "../../../../src/gui/frontend/connection/notifications.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("关注状态通过当前 WebSocket 按序发送，重连重新上报，主动关闭后不重连", async () => {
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
	let focused = true;
	const document = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => focused });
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
		focused = false;
		page.dispatchEvent(new Event("blur"));
		focused = true;
		page.dispatchEvent(new Event("focus"));
		expect(first.sent.slice(1)).toEqual([
			{ kind: "attention", value: { focused: false, destination: "web:browser" } },
			{ kind: "attention", value: { focused: true, destination: "web:browser" } },
		]);
		await connection.send({ sessionId: null, value: { action: "observe", visible: true, report: "sessionStats" } });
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
		document.visibilityState = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(sockets).toHaveLength(2);
		expect(second.sent).toHaveLength(1);
		expect(fetch).not.toHaveBeenCalled();
	} finally { connection.close(); }
});

function androidPage() {
	const sent: { kind: string; id?: number }[] = [];
	let lastChannel = 0;
	const closed: number[] = [];
	const bridge = Object.assign(new EventTarget(), {
		postMessage(data: string) {
			const connect = /^connect:(\d+)$/.exec(data);
			if (connect) lastChannel = Number(connect[1]);
			else if (data.startsWith("close:")) closed.push(Number(data.slice(6)));
			else sent.push(JSON.parse(data));
		},
	});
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
	function handshake(serverId: string) {
		const channel = lastChannel;
		const receive = (message: unknown) => bridge.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ channel, message }) }));
		receive({ kind: "ready" });
		receive({ kind: "delivery", value: { kind: "frame", id: 1, events: [
			{ type: "selected", session: { id: "s1", cwd: "/workspace", path: "/sessions/s1.jsonl" } },
			{ type: "client", id: "client", serverId },
			{ type: "snapshot", value: { ...sessionSnapshot(), sessionId: "s1", cwd: "/workspace" } },
		] } });
		paint();
		return { receive, channel };
	}
	function open() {
		const status = vi.fn();
		const connection = connectGui(status, vi.fn());
		const page = handshake("engine");
		expect(status).toHaveBeenLastCalledWith("connected");
		return { connection, status, ...page };
	}
	return { open, handshake, sent, network, closed, document, channel: () => lastChannel };
}

it("Android 页面接收首帧并上报焦点，不注册浏览器通知目标", () => {
	const { open, sent, closed, document } = androidPage();
	const page = open();
	document.visibilityState = "hidden";
	document.dispatchEvent(new Event("visibilitychange"));
	page.connection.close();
	expect(closed).toEqual([page.channel]);
	expect(sent).toEqual([
		{ kind: "attention", value: { focused: true, destination: null } },
		{ kind: "ack", id: 1 },
		{ kind: "attention", value: { focused: false, destination: null } },
	]);
});

it("Android 从本机引擎读取文件列表，不访问网络", async () => {
	const { open, sent, network } = androidPage();
	const { connection, receive } = open();
	try {
		const query = { query: "workspaceFiles", cwd: "/workspace", path: "" } as const;
		const files = connection.query({ sessionId: null, value: query });
		expect(sent.at(-1)).toMatchObject({ kind: "query", value: { sessionId: null, value: query } });
		const entries = [{ kind: "file", name: "示例.txt", path: "示例.txt" }];
		receive({ kind: "result", id: sent.at(-1)?.id, value: entries });
		expect(await files).toEqual(entries);
		expect(network).not.toHaveBeenCalled();
	} finally { connection.close(); }
});

it("Android 后台断开后回到前台自动重连，不重发未确认操作，也不显示旧连接的文件预览", async () => {
	const { open, handshake, sent, document, channel } = androidPage();
	const page = open();
	const file = { query: "previewFile", cwd: "/workspace", path: "示例.txt" } as const;
	const preview = page.connection.query({ sessionId: null, value: file });
	const oldId = sent.at(-1)?.id;
	const action = page.connection.send({ sessionId: "s1", value: { action: "new" } });
	document.visibilityState = "hidden";
	page.receive({ kind: "disconnected", message: "引擎进程已退出" });
	await expect(action).rejects.toThrow("可能已执行");
	await expect(preview).rejects.toThrow("查询连接中断");
	expect(channel()).toBe(page.channel);
	expect(page.status).toHaveBeenLastCalledWith("connecting");
	document.visibilityState = "visible";
	document.dispatchEvent(new Event("visibilitychange"));
	const next = handshake("engine");
	expect(next.channel).not.toBe(page.channel);
	expect(page.status).toHaveBeenLastCalledWith("connected");
	try {
		expect(sent.filter(command => command.kind === "action")).toHaveLength(1);
		const request = page.connection.query({ sessionId: null, value: file });
		const result = (text: string) => ({ path: file.path, content: { kind: "text", text }, diffs: [] });
		page.receive({ kind: "result", id: oldId, value: result("旧正文") });
		next.receive({ kind: "result", id: sent.at(-1)?.id, value: result("新正文") });
		expect(await request).toEqual(result("新正文"));
	} finally { page.connection.close(); }
});
