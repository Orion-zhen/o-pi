import { text } from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";
import { MessageChannelMain, utilityProcess } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { openServiceChannel } from "../../src/desktop/backend/services/client.ts";
import { createDesktopWebSocket } from "../../src/desktop/backend/services/websocket-client.ts";
import { forkDesktopWorker } from "../../src/desktop/backend/services/host.ts";
import type { ServiceCall, ServiceRequest } from "../../src/desktop/backend/services/contract.ts";

const channels = vi.hoisted(() => [] as Electron.MessageChannelMain[]);

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	class Port extends EventEmitter {
		postMessage = vi.fn();
		start = vi.fn();
		close = vi.fn();
	}
	return {
		MessageChannelMain: class {
			port1 = new Port();
			port2 = new Port();
			constructor() { channels.push(this); }
		},
		utilityProcess: { fork: vi.fn(() => Object.assign(new EventEmitter(), { postMessage: vi.fn() })) },
		net: { WebSocket: class { constructor() { throw new Error("socket creation failed"); } } },
		session: { defaultSession: {} },
	};
});

beforeEach(() => { vi.clearAllMocks(); channels.length = 0; });

it("系统优先使用 SOCKS5 时，网页请求不走备用直连", async () => {
	const { port1 } = new MessageChannelMain();
	const { host } = openServiceChannel(port1);
	vi.mocked(port1.postMessage).mockImplementationOnce(({ id }: ServiceCall) => {
		port1.emit("message", { data: { id, kind: "proxy", value: "SOCKS5 proxy.test:1080; DIRECT" } });
	});
	await expect(host.resolveProxy("https://example.test")).resolves.toBe("socks5://proxy.test:1080");
});

it.each([false, true])("子代理通道关闭（已收到退出码：%s）后结束输出并报告一次退出", async (exited) => {
	const { port1 } = new MessageChannelMain();
	const { port2: channel } = new MessageChannelMain();
	const { host } = openServiceChannel(port1);
	vi.mocked(port1.postMessage).mockImplementationOnce(({ id }: ServiceCall) => {
		port1.emit("message", { data: { id, kind: "port" }, ports: [channel] });
	});
	const child = host.spawnAgent(process.cwd(), {});
	const error = vi.fn(), close = vi.fn();
	child.on("error", error).on("close", close);
	const output = Promise.all([text(child.stdout), text(child.stderr)]);
	await setImmediate();
	channel.emit("message", { data: { kind: "stdout", data: Buffer.from("done") } });
	if (exited) channel.emit("message", { data: { kind: "exit", code: 0 } });
	channel.emit("close");
	expect(await output).toEqual(["done", ""]);
	expect(close).toHaveBeenCalledExactlyOnceWith(exited ? 0 : 1);
	expect(error).toHaveBeenCalledTimes(exited ? 0 : 1);
});

it.each(["websocket", "spawn"] as const)("%s 创建失败返回请求错误，不交付失效端口并释放通道", (kind) => {
	const child = forkDesktopWorker("backend.mjs", [], { stdio: "pipe" });
	const root = channels[0];
	if (!root) throw new Error("缺少宿主通道");
	if (kind === "spawn") vi.mocked(utilityProcess.fork).mockImplementationOnce(() => { throw new Error("spawn creation failed"); });
	const request: ServiceRequest = kind === "websocket"
		? { kind, url: "ws://example.test", options: {} } : { kind, cwd: "/work", env: {} };
	root.port1.emit("message", { data: { id: 7, request } satisfies ServiceCall });
	expect(root.port1.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 7, kind: "error", message: expect.stringContaining("creation failed") });
	const service = channels[1];
	if (!service) throw new Error("缺少服务通道");
	expect(service.port1.postMessage).not.toHaveBeenCalled();
	expect(service.port1.close).toHaveBeenCalled();
	expect(service.port2.close).toHaveBeenCalled();
	child.emit("exit", 0);
});

it("子进程 WebSocket 依次转发多字节文本、字节和 Blob，排空后关闭通道", async () => {
	const { port1 } = new MessageChannelMain();
	const open = vi.fn(async () => port1);
	const Socket = createDesktopWebSocket(open);
	const socket = new Socket("ws://localhost/test");
	await setImmediate();
	port1.emit("message", { data: { kind: "open", protocol: "", extensions: "" } });
	socket.send("多字节文本");
	socket.send(new Uint8Array([1, 2, 3]));
	socket.send(new Blob(["二进制"]));
	await setImmediate();
	expect(vi.mocked(port1.postMessage).mock.calls.map(([command]) => command)).toEqual([
		{ kind: "send", data: "多字节文本" },
		{ kind: "send", data: new Uint8Array([1, 2, 3]) },
		{ kind: "send", data: new TextEncoder().encode("二进制") },
	]);
	const bytes = Buffer.byteLength("多字节文本二进制") + 3;
	expect(socket.bufferedAmount).toBe(bytes);
	port1.emit("message", { data: { kind: "drain", bytes } });
	expect(socket.bufferedAmount).toBe(0);
	socket.close();
	port1.emit("message", { data: { kind: "close", code: 1000, reason: "", wasClean: true } });
	await setImmediate();
	expect(port1.close).toHaveBeenCalledOnce();
});
