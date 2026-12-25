import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { readWorkspaceInfo } from "./path.ts";
import type { RecordRequest, Request, RequestFrame, SessionRequest } from "../protocol.ts";

export interface WorkerProcess {
	child: ChildProcessWithoutNullStreams;
	env: NodeJS.ProcessEnv;
	label: string;
	spawnError(error: Error): string;
	exitMessage(code: number | null, stderr: string): string;
}

interface Pending {
	update?: () => void;
	data(bytes: Buffer): void;
	resolve(value: unknown): void;
	reject(cause: unknown): void;
	consumerError?: { cause: unknown };
}

/** 消费失败后排空到本请求的结束帧，其他请求仍可使用同一连接。 */
function deliver(pending: Pending, consume: () => void) {
	if (pending.consumerError) return;
	try { consume(); } catch (cause) { pending.consumerError = { cause }; }
}

export class RemoteOperationError extends Error {
	constructor(readonly code: string | null, message: string) { super(message); }
}

type Command = Exclude<Request, RecordRequest>;

export interface RemoteSession {
	request(command: Command, data?: (bytes: Buffer) => void, signal?: AbortSignal): Promise<unknown>;
	collect(command: Command, maxBytes: number, signal?: AbortSignal, onUpdate?: (bytes: Buffer) => void): Promise<{ value: unknown; bytes: Buffer }>;
	records(command: RecordRequest, maxBytes: number, add: (value: unknown) => void, signal?: AbortSignal): Promise<void>;
	closed: Promise<void>;
	disconnected(): boolean;
	dispose(): Promise<void>;
}

/** 握手是第一个请求。断线后不重连或重放。 */
export async function openWorkerSession({ child, label, spawnError, exitMessage }: WorkerProcess, path: string, signal?: AbortSignal) {
	const pending = new Map<number, Pending>();
	let next = 0, diagnostic = "";
	let failure: Error | undefined;
	let closing: Promise<void> | undefined;
	const onExit = () => child.kill();
	process.once("exit", onExit);
	function invalidate(reason: string) {
		if (failure) return;
		failure = new Error(`${label} connection closed; command or write outcome unknown. ${reason}`);
		for (const p of pending.values()) p.reject(failure);
		pending.clear();
	}
	function end(reason: string) {
		invalidate(reason);
		child.kill();
	}
	const closed = new Promise<void>(resolve => child.once("close", code => {
		process.off("exit", onExit);
		invalidate(exitMessage(code, diagnostic.trim())); resolve();
	}));
	child.on("error", e => end(spawnError(e)));
	child.stdin.on("error", e => end(e.message));
	child.stderr.on("data", (b: Buffer) => { diagnostic = (diagnostic + b.toString()).slice(-4096); });
	let tail = "";
	function receive(line: string) {
		const frame: unknown = JSON.parse(line);
		if (!Array.isArray(frame)) throw new Error("Invalid worker response");
		const [id, op, v, message]: unknown[] = frame;
		if (typeof id !== "number") throw new Error("Invalid worker response id");
		const p = pending.get(id);
		if (!p) throw new Error("Unexpected worker response id");
		if (op === "update" && p.update) { deliver(p, p.update); return; }
		if (op === "data" && typeof v === "string") { deliver(p, () => p.data(Buffer.from(v, "base64"))); return; }
		if (op === "ok") {
			if (p.consumerError) p.reject(p.consumerError.cause);
			else p.resolve(v);
		}
		else if (op === "error" && (v === null || typeof v === "string") && typeof message === "string") p.reject(new RemoteOperationError(v, message));
		else throw new Error("Invalid worker response");
		pending.delete(id);
	}
	child.stdout.setEncoding("utf8").on("data", (text: string) => {
		if (failure) return;
		try {
			const lines = (tail + text).split("\n");
			tail = lines.pop() ?? "";
			if (tail.length > 65536) throw new Error("Oversized worker frame");
			for (const line of lines) {
				if (line.length > 65536) throw new Error("Oversized worker frame");
				receive(line);
			}
		} catch (e) { end(String(e)); }
	});
	function write(...frame: RequestFrame) { child.stdin.write(JSON.stringify(frame) + "\n"); }
	function request(command: SessionRequest, data: (b: Buffer) => void = () => {}, signal?: AbortSignal, update?: () => void): Promise<unknown> {
		const id = ++next;
		if (failure) return Promise.reject(failure);
		signal?.throwIfAborted();
		const abort = () => { if (!failure) write(id, "cancel"); };
		signal?.addEventListener("abort", abort, { once: true });
		return new Promise<unknown>((resolve, reject) => {
			pending.set(id, { data, resolve, reject, ...(update && { update }) });
			write(id, ...command);
		}).finally(() => signal?.removeEventListener("abort", abort));
	}
	/** 每个 update 和最终结果独立限长，流式命令仍直接用 request 消费原始块。 */
	async function collect(command: Request, maxBytes: number, signal?: AbortSignal, onUpdate?: (bytes: Buffer) => void) {
		let chunks: Buffer[] = [];
		let size = 0;
		function take() {
			const bytes = Buffer.concat(chunks, size);
			chunks = [];
			size = 0;
			return bytes;
		}
		const value = await request(command, chunk => {
			size += chunk.length;
			if (size > maxBytes) {
				chunks = [];
				throw new Error(`Oversized worker response: ${command[0]}`);
			}
			chunks.push(chunk);
		}, signal, onUpdate && (() => onUpdate(take())));
		return { value, bytes: take() };
	}
	function dispose() {
		if (closing) return closing;
		invalidate("Workspace closed");
		child.stdin.end();
		const deadline = setTimeout(() => child.kill(), 5000);
		return closing = closed.finally(() => clearTimeout(deadline));
	}
	async function records(command: RecordRequest, maxBytes: number, add: (value: unknown) => void, signal?: AbortSignal) {
		const { bytes } = await collect(command, maxBytes, signal, record => add(JSON.parse(record.toString())));
		if (bytes.length) throw new Error(`Incomplete worker record: ${command[0]}`);
	}
	const abort = () => { void dispose(); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		signal?.throwIfAborted();
		const info = readWorkspaceInfo(await request(["open-workspace", path]));
		signal?.throwIfAborted();
		const session: RemoteSession = { request, collect, records, closed, disconnected: () => failure !== undefined, dispose };
		return { info, session };
	} catch (error) {
		await dispose();
		signal?.throwIfAborted();
		throw error;
	} finally { signal?.removeEventListener("abort", abort); }
}
