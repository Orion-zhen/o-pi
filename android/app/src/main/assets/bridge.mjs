import { Socket } from "node:net";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";

// 控制通道随服务进程存活。页面和媒体流各用独立套接字。
const control = new Socket({ fd: Number(process.argv[2]), readable: true, writable: true });
let engine;
let disconnect;

async function launch() {
	process.chdir(process.env.HOME);
	const { startEngine } = await import("./app/engine.mjs");
	return startEngine(process.cwd(), event => control.write(`${JSON.stringify(event)}\n`));
}

function connect(socket) {
	disconnect?.();
	const page = engine.connect(json => socket.write(`${json}\n`));
	function close() {
		disconnect = undefined;
		socket.off("close", close).off("data", receive);
		page.close();
		socket.destroy();
	}
	// 仅 LF 结束一帧。JSON 正文可以包含 Unicode 行分隔符，断开时丢弃尾段。
	let tail = "";
	function receive(chunk) {
		const frames = chunk.split("\n");
		frames[0] = tail + frames[0];
		tail = frames.pop();
		try {
			for (const json of frames) page.receive(json);
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			close();
		}
	}
	disconnect = close;
	socket.setEncoding("utf8").on("data", receive).on("close", close);
	socket.write("\n");
}

async function respond(socket, { url, method, range }) {
	const controller = new AbortController();
	socket.on("close", () => controller.abort());
	try {
		const request = new Request(url, { method, headers: range ? { range } : {}, signal: controller.signal });
		const { status, headers, body } = await engine.file(request);
		socket.write(`${JSON.stringify({ status, headers: Object.fromEntries(headers) })}\n`);
		if (body) await pipeline(body, socket);
		else socket.end();
	} catch {
		socket.destroy();
	}
}

for await (const line of createInterface({ input: control })) {
	const { fd, file, stop } = JSON.parse(line);
	if (stop) {
		engine.stop(stop);
		continue;
	}
	const socket = new Socket({ fd, readable: true, writable: true });
	socket.on("error", () => socket.destroy());
	if (file) {
		void respond(socket, file);
		continue;
	}
	if (!engine) {
		try {
			engine = await launch();
		} catch (error) {
			socket.end(`Node 启动失败: ${error.message}\n`);
			continue;
		}
	}
	connect(socket);
}
