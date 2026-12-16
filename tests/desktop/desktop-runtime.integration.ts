import { childResult, probeChild } from "../helpers/child-process.ts";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import path from "node:path";
import { test, expect } from "../gui/helpers/workspace.ts";
import { readCoordinatorMessages, writeCoordinatorMessage } from "../../src/harness/integrations/discord-presence/coordinator/protocol.ts";

const executable: unknown = createRequire(import.meta.url)("electron");
if (typeof executable !== "string") throw new Error("缺少 Electron 可执行文件路径");

test("打包后端可在 Node 模式启动协调进程并正常退出，无需桌面窗口", async ({ workspace: { home, cwd, env } }) => {
	const entry = path.join(home, "desktop-app");
	await cp(path.resolve("dist/desktop/app"), entry, { recursive: true });
	const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\opi-desktop-test-${path.basename(home)}` : path.join(home, "presence.sock");
	const child = spawn(executable, [path.join(entry, "backend.mjs"), "--opi-discord-daemon", endpoint], {
		cwd, env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
	});
	let stderr = "";
	let peer: Socket | undefined;
	child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
	try {
		await expect(async () => {
			if (child.exitCode !== null) throw new Error(`协调进程退出: ${child.exitCode}\n${stderr}`);
			peer = await new Promise<Socket | undefined>((resolve) => {
				const socket = createConnection(endpoint);
				socket.once("connect", () => resolve(socket));
				socket.once("error", () => { socket.destroy(); resolve(undefined); });
			});
			expect(peer).toBeDefined();
		}).toPass({ timeout: 10_000 });
		if (!peer) throw new Error("协调进程未接受连接");
		const socket = peer;
		const status = new Promise<unknown>((resolve, reject) => {
			socket.once("close", () => reject(new Error("协调连接已关闭")));
			readCoordinatorMessages(socket, resolve);
			writeCoordinatorMessage(socket, { type: "register", participantId: "probe", startedAt: 100,
				config: { applicationId: "123456789012345678", updateIntervalMs: 5000, retryIntervalMs: 30000 } });
		});
		expect(await status).toMatchObject({ type: "status", groupStartedAt: 100 });
		socket.destroy();
		await expect.poll(() => child.exitCode).toBe(0);
	} finally {
		peer?.destroy();
		if (child.exitCode === null && child.signalCode === null) await new Promise<void>((resolve) => {
			child.once("close", () => resolve());
			child.kill("SIGKILL");
		});
	}
});

test("无窗口 Utility Process 通过私有通道回传审批、进度及用量", async ({ workspace: { home, cwd, env } }) => {
	const entry = path.resolve("dist/desktop/app/backend.mjs");
	const launcher = path.join(home, "utility.cjs");
	await writeFile(launcher, `
		const { app, utilityProcess, MessageChannelMain } = require("electron");
		const { finished } = require("node:stream/promises");
		app.disableHardwareAcceleration();
		app.whenReady().then(() => {
			const child = utilityProcess.fork(process.argv.at(-1), [], { cwd: process.cwd(), env: process.env, stdio: "pipe" });
			const { port1, port2 } = new MessageChannelMain();
			child.postMessage(null, [port2]);
			port1.start();
			child.stdout.pipe(process.stdout);
			child.stderr.pipe(process.stderr);
			const drained = Promise.all([finished(child.stdout), finished(child.stderr)]);
			child.once("exit", async code => { await drained; port1.close(); app.exit(code); });
		});
	`);
	const result = await probeChild(executable, ["--no-sandbox", launcher, entry], cwd, env);
	expect(result).toMatchObject(childResult);
	await expect(readFile(path.join(cwd, "blocked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});
