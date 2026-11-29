import type { NativeAtomicReplaceOptions } from "../../filesystem/contracts/native.ts";
import { spawn } from "node:child_process";
import { win32 } from "node:path";
import { sshHelperModule } from "../../../../scripts/build/ssh-helper.ts" with { type: "macro" };
import type { LspTransport } from "../../lsp/types.ts";
import { lspStream } from "./lsp.ts";
import type { Request, RequestFrame } from "./protocol.ts";

function sshProgram(): string {
	if (process.platform !== "win32") return "ssh";
	const root = process.env.SystemRoot;
	if (!root) throw new Error("Missing Windows SystemRoot");
	return win32.join(root, "System32", "OpenSSH", "ssh.exe");
}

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
	reject(error: Error): void;
}

export class RemoteOperationError extends Error {
	constructor(readonly code: string | null, message: string) { super(message); }
}

/** 每个请求有独立编号。子进程关闭即终止整次会话，不建立后备连接。 */
export function startSshSession(host: string) {
	const bootstrap = `exec node --input-type=module -e 'import {createInterface} from "node:readline"; const lines=createInterface({input:process.stdin})[Symbol.asyncIterator](); const helper=await import((await lines.next()).value); await helper.serve(lines)'`;
	const child = spawn(sshProgram(), [...sshArgs(host), bootstrap], { stdio: "pipe", env: sshEnv(), windowsHide: true });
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
	const closed = new Promise<void>(resolve => child.once("close", () => {
		process.off("exit", onExit);
		invalidate(diagnostic.trim()); resolve();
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
		if (op === "update" && p.update) { p.update(); return; }
		if (op === "data" && typeof v === "string") { p.data(Buffer.from(v, "base64")); return; }
		if (op === "ok") p.resolve(v);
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
	child.stdin.write(sshHelperModule() + "\n");
	function write(...frame: RequestFrame) { child.stdin.write(JSON.stringify(frame) + "\n"); }
	function request(command: Request, data: (b: Buffer) => void = () => {}, signal?: AbortSignal, update?: () => void, id = ++next): Promise<unknown> {
		if (failure) return Promise.reject(failure);
		signal?.throwIfAborted();
		const abort = () => { if (!failure) write(id, "cancel"); };
		signal?.addEventListener("abort", abort, { once: true });
		return new Promise<unknown>((resolve, reject) => {
			pending.set(id, { data, resolve, reject, ...(update && { update }) });
			write(id, ...command);
		}).finally(() => signal?.removeEventListener("abort", abort));
	}
	async function upload(id: number, bytes: Uint8Array, signal?: AbortSignal) {
		const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let offset = 0; offset < buffer.length; offset += 32768) {
			if (failure) throw failure;
			signal?.throwIfAborted();
			const frame: RequestFrame = [id, "chunk", buffer.subarray(offset, offset + 32768).toString("base64")];
			// 等本地管道接收当前帧，不等远端逐块回复；seal 在所有数据帧之后确认写入。
			await new Promise<void>((resolve, reject) => child.stdin.write(JSON.stringify(frame) + "\n", error => error ? reject(failure ?? error) : resolve()));
		}
	}
	async function replaceFile<T>(path: string, bytes: Uint8Array, options: NativeAtomicReplaceOptions<T>): Promise<T> {
		const id = ++next;
		const { signal } = options;
		await request(["write", path, options.mode ?? null], undefined, signal, undefined, id);
		try {
			await upload(id, bytes, signal);
			await request(["seal", id], undefined, signal);
			signal?.throwIfAborted();
			const result = await options.beforeCommit();
			await request(["finish-write", id, true], undefined, signal);
			return result;
		} catch (error) {
			await request(["finish-write", id, false]).catch(() => {});
			throw error;
		}
	}
	return { request, replaceFile, closed, disconnected: () => failure !== undefined, async connectLsp(transport: LspTransport, cwd: string) {
		const id = ++next;
		return lspStream(data => request(["lsp", transport, cwd], data, undefined, undefined, id),
			bytes => request(["feed", id, bytes]), () => { if (!failure) write(id, "cancel"); });
	}, dispose() {
		if (closing) return closing;
		invalidate("Workspace closed");
		child.stdin.end();
		const deadline = setTimeout(() => child.kill(), 5000);
		return closing = closed.finally(() => clearTimeout(deadline));
	} };
}
export type SshSession = ReturnType<typeof startSshSession>;
