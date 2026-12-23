import { Socket } from "node:net";
import { createInterface } from "node:readline";

// 控制管道只传本进程的文件描述符。业务消息走各连接自己的全双工流。
const control = new Socket({ fd: Number(process.argv[2]), writable: false });
let engine;
let active;

function disconnect(socket) {
	if (active !== socket) return;
	active = undefined;
	engine.receive('{"kind":"unsubscribe"}');
	socket.destroy();
}

for await (const fd of createInterface({ input: control })) {
	const socket = new Socket({ fd: Number(fd), readable: true, writable: true });
	socket.on("error", () => socket.destroy());
	if (!engine) {
		try {
			const { startEngine } = await import("./app/engine.mjs");
			engine = startEngine(process.cwd(), json => active?.write(`${json}\n`));
		} catch (error) {
			socket.end(`Node 启动失败: ${error.message}\n`);
			continue;
		}
	}
	if (active) disconnect(active);
	active = socket;
	const messages = createInterface({ input: socket });
	messages.on("line", json => {
		if (active !== socket) return;
		try {
			engine.receive(json);
		} catch {
			// 流在一帧中途断开时，readline 仍会交出尾行。
			disconnect(socket);
		}
	});
	messages.on("error", () => disconnect(socket));
	socket.on("close", () => disconnect(socket));
	socket.write("\n");
}

if (active) disconnect(active);
await engine?.dispose();
