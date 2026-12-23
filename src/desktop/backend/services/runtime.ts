import { initializeApplication } from "../../../harness/runtime/initialize.ts";
import { setHostServices } from "../../../harness/platform/process/host-services.ts";
import { openServiceChannel, servicePort } from "./client.ts";
import { createDesktopWebSocket } from "./websocket-client.ts";

export async function initializeDesktopWorker(): Promise<() => void> {
	// forkDesktopWorker 在返回前发送首条消息，仅用于移交服务端口。
	const event = await new Promise<Electron.MessageEvent>(resolve => process.parentPort.once("message", resolve));
	const port = servicePort(event);
	// 协调进程复用打包入口但运行于 Node 模式，不能在模块加载时导入 Electron API。
	await initializeApplication();
	const { net } = await import("electron");
	const { openWebSocket, host } = openServiceChannel(port);
	setHostServices(host);
	globalThis.fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init);
	Object.assign(globalThis, { WebSocket: createDesktopWebSocket(openWebSocket) });
	return () => port.close();
}
