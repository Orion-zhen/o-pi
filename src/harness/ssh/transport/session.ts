import { spawn } from "node:child_process";
import type { Request, RequestFrame, SessionRequest } from "../../../remote-worker/protocol.ts";
import type { SshTarget } from "../target.ts";
import { sshProgram } from "../program.ts";

function sshEnv(): NodeJS.ProcessEnv {
	if (process.platform === "win32") {
		const { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA } = process.env;
		return { SystemRoot, USERPROFILE, USERNAME, PATH, TEMP, SSH_AUTH_SOCK, PROGRAMDATA };
	}
	const { HOME, USER, PATH, SSH_AUTH_SOCK, LANG } = process.env;
	return { HOME, USER, PATH, SSH_AUTH_SOCK, LANG };
}

function sshArgs(host: string): string[] {
	return ["-T", "-a", "-x", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oClearAllForwardings=yes", "-oPermitLocalCommand=no", "-oConnectTimeout=10", "-oServerAliveInterval=15", "-oServerAliveCountMax=2",
		"--", host];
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

export interface SshSession {
	request(command: Request, data?: (bytes: Buffer) => void, signal?: AbortSignal): Promise<unknown>;
	collect(command: Request, maxBytes: number, signal?: AbortSignal, onUpdate?: (bytes: Buffer) => void): Promise<{ value: unknown; bytes: Buffer }>;
	closed: Promise<void>;
	disconnected(): boolean;
	dispose(): Promise<void>;
}

/** 握手是第一个请求。断线后不重连或重放。 */
export function startSshSession({ host, path }: SshTarget) {
	const child = spawn(sshProgram(), [...sshArgs(host), "opi-remote-worker"], { stdio: "pipe", env: sshEnv(), windowsHide: true });
	const pending = new Map<number, Pending>();
	let next = 0, diagnostic = "";
	let failure: Error | undefined;
	let closing: Promise<void> | undefined;
	const onExit = () => child.kill();
	process.once("exit", onExit);
	function invalidate(reason: string) {
		if (failure) return;
		failure = new Error(`SSH connection closed; command or write outcome unknown. ${reason}`);
		for (const p of pending.values()) p.reject(failure);
		pending.clear();
	}
	function end(reason: string) {
		invalidate(reason);
		child.kill();
	}
	const closed = new Promise<void>(resolve => child.once("close", code => {
		process.off("exit", onExit);
		invalidate(code === 127 ? `Install opi-remote-worker in the remote SSH PATH. ${diagnostic.trim()}` : diagnostic.trim()); resolve();
	}));
	child.on("error", e => end("code" in e && e.code === "ENOENT" ? `OpenSSH client not found: ${sshProgram()}` : e.message));
	child.stdin.on("error", e => end(e.message));
	child.stderr.on("data", (b: Buffer) => { diagnostic = (diagnostic + b.toString()).slice(-4096); });
	let tail = "";
	function receive(line: string) {
		const frame: unknown = JSON.parse(line);
		if (!Array.isArray(frame)) throw new Error("Invalid SSH response");
		const [id, op, v, message]: unknown[] = frame;
		const p = typeof id === "number" && pending.get(id);
		if (!p || typeof id !== "number") throw new Error("Unexpected SSH response id");
		if (op === "update" && p.update) { deliver(p, p.update); return; }
		if (op === "data" && typeof v === "string") { deliver(p, () => p.data(Buffer.from(v, "base64"))); return; }
		if (op === "ok") {
			if (p.consumerError) p.reject(p.consumerError.cause);
			else p.resolve(v);
		}
		else if (op === "error" && (v === null || typeof v === "string") && typeof message === "string") p.reject(new RemoteOperationError(v, message));
		else throw new Error("Invalid SSH response");
		pending.delete(id);
	}
	child.stdout.setEncoding("utf8").on("data", (text: string) => {
		if (failure) return;
		try {
			const lines = (tail + text).split("\n");
			tail = lines.pop() ?? "";
			if (tail.length > 65536) throw new Error("Oversized SSH frame");
			for (const line of lines) {
				if (line.length > 65536) throw new Error("Oversized SSH frame");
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
				throw new Error(`Oversized SSH response: ${command[0]}`);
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
	const session: SshSession = { request, collect, closed, disconnected: () => failure !== undefined, dispose };
	const handshake = request(["open-workspace", path]).then(info => ({ info, session }));
	return { handshake, dispose };
}
