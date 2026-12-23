import { mkdirSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

// 控制管道只传本进程的文件描述符。业务消息走各连接自己的全双工流。
const control = new Socket({ fd: Number(process.argv[2]), writable: false });
let receive;
let active;

async function launch() {
	const agent = join(process.env.HOME, ".pi/agent");
	const workspace = join(process.env.HOME, "workspace");
	mkdirSync(agent, { recursive: true });
	if (mkdirSync(workspace, { recursive: true })) {
		writeFileSync(join(workspace, "示例.txt"), "这是手机上的私有工作区。\n文件保存在本机，更新应用不会覆盖此目录。\n");
	}
	process.env.PI_CODING_AGENT_DIR = agent;
	process.chdir(workspace);
	const { startEngine } = await import("./app/engine.mjs");
	return startEngine(process.cwd(), json => active?.write(`${json}\n`));
}

function disconnect(socket) {
	if (active !== socket) return;
	active = undefined;
	receive('{"kind":"unsubscribe"}');
	socket.destroy();
}

for await (const fd of createInterface({ input: control })) {
	const socket = new Socket({ fd: Number(fd), readable: true, writable: true });
	socket.on("error", () => socket.destroy());
	if (!receive) {
		try {
			receive = await launch();
		} catch (error) {
			socket.end(`Node 启动失败: ${error.message}\n`);
			continue;
		}
	}
	if (active) disconnect(active);
	active = socket;
	// 仅 LF 结束一帧。JSON 正文可以包含 Unicode 行分隔符，断开时丢弃尾段。
	let tail = "";
	socket.setEncoding("utf8").on("data", chunk => {
		if (active !== socket) return;
		const frames = chunk.split("\n");
		frames[0] = tail + frames[0];
		tail = frames.pop();
		try {
			for (const json of frames) receive(json);
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			disconnect(socket);
		}
	});
	socket.on("close", () => disconnect(socket));
	socket.write("\n");
}
