import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import net from "node:net";

import { settleUntil, withTimeout } from "./timeout.ts";
import type { LspTransport } from "../types.ts";

const STDERR_TAIL_BYTES = 8192;
const CLOSE_TIMEOUT_MS = 1000;

/** 已建立的 LSP 字节流连接及其底层资源。 */
export interface LspTransportConnection {
	readonly parentProcessId: number | null;
	readonly reader: NodeJS.ReadableStream;
	readonly writer: NodeJS.WritableStream;
	/** 首次流错误或底层退出的原因，连接决定是否仍需报告。 */
	readonly failure: Promise<Error>;
	/** stdio child 退出或 TCP socket 关闭时 resolve。 */
	readonly closed: Promise<void>;
	stderrTail?(): string | undefined;
	close(): Promise<void>;
}

export type TrackLspGroup = (child: ChildProcessWithoutNullStreams) => void;

export async function connectLspTransport(transport: LspTransport, root: string, timeoutMs: number, trackGroup?: TrackLspGroup): Promise<LspTransportConnection> {
	const failure = Promise.withResolvers<Error>();
	const streams = transport.type === "stdio"
		? connectStdio(transport.command, transport.args, root, failure.resolve, trackGroup)
		: await connectTcp(transport.host, transport.port, timeoutMs, failure.resolve);
	return { ...streams, failure: failure.promise };
}

function connectStdio(command: string, args: readonly string[], cwd: string, fail: (error: Error) => void, trackGroup?: TrackLspGroup) {
	const child = spawn(command, [...args], { cwd, stdio: "pipe", detached: !!trackGroup && process.platform !== "win32", windowsHide: true });
	let stderr = Buffer.alloc(0);
	child.stderr.on("data", (chunk: Buffer) => {
		stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES);
	});
	child.on("error", fail);
	child.stdin.on("error", fail);
	child.stdout.on("error", fail);
	child.stderr.on("error", fail);
	if (child.pid === undefined) throw new Error(`server failed to start: ${command}`);

	const closed = new Promise<void>(resolve => child.once("exit", (code, signal) => {
		resolve();
		fail(new Error(`server exited${code === null ? "" : ` ${code}`}${signal === null ? "" : ` ${signal}`}`));
	}));
	trackGroup?.(child);
	return {
		parentProcessId: trackGroup ? null : process.pid,
		reader: child.stdout,
		writer: child.stdin,
		closed,
		stderrTail: () => stderr.toString("utf8").trim() || undefined,
		async close() {
			if (child.exitCode !== null || child.signalCode !== null) return;
			child.kill("SIGTERM");
			if (await settleUntil(closed, Date.now() + CLOSE_TIMEOUT_MS)) return;
			child.kill("SIGKILL");
			await settleUntil(closed, Date.now() + CLOSE_TIMEOUT_MS);
		},
	};
}

async function connectTcp(host: string, port: number, timeoutMs: number, fail: (error: Error) => void) {
	const socket = net.createConnection({ host, port, noDelay: true });
	socket.on("error", fail);
	const closed = new Promise<void>(resolve => socket.once("close", () => {
		resolve();
		fail(new Error("connection closed"));
	}));
	try {
		await withTimeout(once(socket, "connect"), timeoutMs);
	} catch (error) {
		socket.destroy();
		throw error;
	}
	return {
		parentProcessId: null,
		reader: socket,
		writer: socket,
		closed,
		async close() {
			if (socket.destroyed) return;
			socket.end();
			if (!await settleUntil(closed, Date.now() + CLOSE_TIMEOUT_MS)) socket.destroy();
		},
	};
}
