import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { isServerMessage, readCoordinatorMessages, writeCoordinatorMessage } from "../../../../../src/harness/integrations/discord-presence/coordinator/protocol.ts";
import { coordinatorInvocation } from "../../../../../src/harness/platform/process/invocation.ts";
import { useTempDir } from "../../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-presence-race-");

async function connect(endpoint: string): Promise<Socket> {
	const socket = createConnection(endpoint);
	await once(socket, "connect");
	return socket;
}

it("并发冷启动和崩溃恢复各选出一个协调进程，最后一员退出时释放端点和锁", async () => {
	const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\${path.basename(temp.path)}` : path.join(temp.path, "c.sock");
	const invocation = coordinatorInvocation(endpoint);
	const children: ChildProcess[] = [];
	const elect = async () => {
		let stderr = "";
		const candidates = Array.from({ length: 3 }, () => {
			const child = spawn(invocation.command, invocation.args, { env: invocation.env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
			child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
			return child;
		});
		children.push(...candidates);
		await vi.waitFor(() => expect(candidates.filter(c => c.exitCode === 0), stderr).toHaveLength(2), { timeout: 5_000 });
		const winner = candidates.find(c => c.exitCode === null);
		if (!winner) throw new Error("没有存活的协调进程");
		const socket = await vi.waitFor(() => connect(endpoint), { timeout: 3_000 });
		return { winner, socket };
	};

	try {
		const first = await elect();
		const killed = once(first.winner, "exit");
		first.winner.kill("SIGKILL");
		first.socket.destroy();
		await killed;
		if (process.platform !== "win32") await access(`${endpoint}.lock.d`);

		const { winner, socket } = await elect();
		const stopped = once(winner, "exit");
		try {
			await new Promise<void>((resolve, reject) => {
				socket.once("close", () => reject(new Error("协调连接已关闭")));
				readCoordinatorMessages(socket, value => {
					if (isServerMessage(value) && value.groupStartedAt === 100) resolve();
					else reject(new Error("协调器返回了无效状态"));
				});
				writeCoordinatorMessage(socket, { type: "register", participantId: "probe", startedAt: 100,
					config: { applicationId: "123456789012345678", updateIntervalMs: 5000, retryIntervalMs: 30000 } });
			});
		} finally { socket.destroy(); }
		expect((await stopped)[0]).toBe(0);
		await expect(connect(endpoint)).rejects.toMatchObject({ code: "ENOENT" });
		if (process.platform !== "win32") await expect(access(`${endpoint}.lock.d`)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await Promise.all(children.filter(c => c.exitCode === null && c.signalCode === null).map(async child => {
			const exited = once(child, "exit");
			child.kill("SIGKILL");
			await exited;
		}));
	}
});
