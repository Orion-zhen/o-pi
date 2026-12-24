import { setImmediate } from "node:timers/promises";
import { MessageChannelMain } from "electron";
import { expect, it, vi } from "vitest";
import { openServiceChannel } from "../../src/desktop/backend/services/client.ts";
import { createDesktopWebSocket } from "../../src/desktop/backend/services/websocket-client.ts";
import type { ServiceCall } from "../../src/desktop/backend/services/contract.ts";

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	class Port extends EventEmitter {
		postMessage = vi.fn();
		start() {}
	}
	return { MessageChannelMain: class { port1 = new Port(); port2 = new Port(); } };
});

it("系统优先使用 SOCKS5 时，网页请求不走备用直连", async () => {
	const { port1 } = new MessageChannelMain();
	const { host } = openServiceChannel(port1);
	vi.mocked(port1.postMessage).mockImplementationOnce(({ id }: ServiceCall) => {
		port1.emit("message", { data: { id, kind: "proxy", value: "SOCKS5 proxy.test:1080; DIRECT" } });
	});
	await expect(host.resolveProxy("https://example.test")).resolves.toBe("socks5://proxy.test:1080");
});

function services() {
	const { port1 } = new MessageChannelMain();
	const { port2: channel } = new MessageChannelMain();
	vi.mocked(port1.postMessage).mockImplementationOnce(({ id }: ServiceCall) => {
		port1.emit("message", { data: { id, kind: "port" }, ports: [channel] });
	});
	return { ...openServiceChannel(port1), channel };
}

it.each([false, true])("子代理通道关闭（已收到退出码：%s）后保留输出并报告一次退出", async (exited) => {
	const { host, channel } = services();
	const stdout = vi.fn(), error = vi.fn(), close = vi.fn();
	host.spawnAgent(process.cwd(), {}, { stdout, stderr: vi.fn(), error, close });
	await setImmediate();
	channel.emit("message", { data: { kind: "stdout", data: Buffer.from("done") } });
	if (exited) channel.emit("message", { data: { kind: "exit", code: 0 } });
	channel.emit("close");
	expect(stdout).toHaveBeenCalledExactlyOnceWith(Buffer.from("done"));
	expect(close).toHaveBeenCalledExactlyOnceWith(exited ? 0 : 1);
	expect(error).toHaveBeenCalledTimes(exited ? 0 : 1);
});

it("Codex 连接建立后发送模型请求并接收流式回复", async () => {
	const { openWebSocket, channel } = services();
	const Socket = createDesktopWebSocket(openWebSocket);
	const socket = new Socket("wss://model.test/codex/responses", { headers: { Authorization: "Bearer test" } });
	const request = JSON.stringify({ type: "response.create", input: [{ role: "user", content: "你好" }] });
	const reply = JSON.stringify({ type: "response.output_text.delta", delta: "你好" });
	const receive = vi.fn();
	socket.addEventListener("open", () => socket.send(request));
	socket.addEventListener("message", receive);
	await setImmediate();
	channel.emit("message", { data: { kind: "open" } });
	await setImmediate();
	expect(channel.postMessage).toHaveBeenCalledWith({ kind: "send", data: request });
	channel.emit("message", { data: { kind: "message", data: reply } });
	expect(receive).toHaveBeenCalledWith(expect.objectContaining({ data: reply }));
});
