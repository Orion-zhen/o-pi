import { rmSync, type WriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { chmod, mkdir, open, rm } from "node:fs/promises";
import { shellOutputDirectory } from "../storage/paths.ts";
import { retainStoragePath } from "../storage/active.ts";
import path from "node:path";
import { finished } from "node:stream/promises";

import type { ShellLimits } from "../shell-runtime/config.ts";
import { SHELL_STRUCTURED_BYTES } from "./structured-output.ts";
import type { CapturedPreview } from "./types.ts";
import { decodeUtf8Prefix, takeTailBytes, trimLeadingUtf8Continuation } from "./utf8.ts";

export type CaptureLocation = { sessionId: string; toolCallId: string } | { temporary: true };

type LogResult = { full_output_path: string } | { full_output_error: string };
type OpenLog = { path: string; stream: WriteStream; closed: Promise<LogResult> };

function logFailure(error: unknown): { full_output_error: string } {
	return { full_output_error: error instanceof Error ? error.message : String(error) };
}

async function openCaptureLog(location: CaptureLocation): Promise<OpenLog> {
	let logPath: string;
	const temporary = "temporary" in location;
	if (temporary) {
		logPath = path.resolve(tmpdir(), "opi-output-" + randomUUID().replaceAll("-", ""));
	} else {
		const dir = path.join(shellOutputDirectory(), sanitizePathPart(location.sessionId));
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await chmodForPlatform(dir, 0o700);
		logPath = path.join(dir, `${sanitizePathPart(location.toolCallId)}.log`);
	}
	const file = await open(logPath, temporary ? "wx" : "w", 0o600);
	// helper 被断线终止时，尚在写入的日志无法交给调用方。
	const onExit = () => { try { rmSync(logPath, { force: true }); } catch { /* 进程已退出。 */ } };
	if (temporary) process.once("exit", onExit);
	try {
		if (!temporary) await chmodForPlatform(logPath, 0o600);
		const stream = file.createWriteStream();
		// 写入可能在命令退出前失败，立即监听并保留诊断。
		const release = temporary ? () => process.off("exit", onExit) : retainStoragePath(logPath);
		const closed = finished(stream, { cleanup: true }).then(
			() => ({ full_output_path: logPath }),
			async (error: unknown) => {
				await rm(logPath, { force: true }).catch(() => undefined);
				return logFailure(error);
			},
		).finally(release);
		return { path: logPath, stream, closed };
	} catch (error) {
		if (temporary) process.off("exit", onExit);
		await file.close().catch(() => undefined);
		await rm(logPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

/** 从第一字节开始落盘，内存中只保留固定大小的原始头尾窗口。 */
export class OutputCapture {
	private readonly modelPreviewBytes: number;
	private readonly window: Buffer;
	private readonly tail: Buffer;
	private totalBytes = 0;
	private lineBreaks = 0;
	private lastByteWasNewline = false;
	private binary = false;

	private constructor(
		private readonly log: OpenLog | { full_output_error: string },
		private readonly limits: ShellLimits,
	) {
		const outputBudget = Math.max(limits.success_output_bytes, limits.failure_output_bytes);
		this.modelPreviewBytes = Math.max(outputBudget * 4, limits.live_output_bytes * 2);
		this.window = Buffer.alloc(Math.max(SHELL_STRUCTURED_BYTES, this.modelPreviewBytes));
		this.tail = this.window.subarray(this.window.length / 2);
	}

	static async create(location: CaptureLocation, limits: ShellLimits): Promise<OutputCapture> {
		const log = await openCaptureLog(location).catch(logFailure);
		return new OutputCapture(log, limits);
	}

	append(data: Buffer): void {
		if (data.byteLength === 0) return;
		const offset = this.totalBytes;
		this.totalBytes += data.byteLength;
		for (const byte of data) {
			if (byte === 0x0a) this.lineBreaks += 1;
			else if (byte === 0x00) this.binary = true;
		}
		this.lastByteWasNewline = data[data.byteLength - 1] === 0x0a;

		if ("stream" in this.log && !this.log.stream.destroyed && offset < this.limits.max_capture_bytes) {
			this.log.stream.write(data.subarray(0, this.limits.max_capture_bytes - offset));
		}

		// 写满前保持连续。溢出后只在后半段循环写入，跳过本块中已被覆盖的字节。
		const prefix = offset < this.window.length ? data.copy(this.window, offset) : 0;
		if (prefix === data.length) return;
		const from = Math.max(prefix, data.length - this.tail.length);
		const writeAt = (offset + from - this.window.length) % this.tail.length;
		const copied = data.copy(this.tail, writeAt, from);
		if (from + copied < data.length) data.copy(this.tail, 0, from + copied);
	}

	liveText(): string {
		const tail = this.recentBytes(this.tail.length);
		const bytes = this.totalBytes <= tail.byteLength ? tail : trimLeadingUtf8Continuation(tail);
		return takeTailBytes(decodeUtf8Prefix(bytes), this.limits.live_output_bytes);
	}

	private preview(budget: number): CapturedPreview {
		if (this.totalBytes <= budget) return { kind: "complete", bytes: this.window.subarray(0, this.totalBytes) };
		const head = this.window.subarray(0, budget / 2);
		return { kind: "split", head, tail: this.recentBytes(budget - head.length), omittedBytes: this.totalBytes - budget };
	}

	private recentBytes(count: number): Buffer {
		if (this.totalBytes <= this.window.length) return this.window.subarray(Math.max(0, this.totalBytes - count), this.totalBytes);
		// end 是环中下一个写入位置。若最近的 count 个字节跨过环首，则先读环末的一段。
		const end = (this.totalBytes - this.window.length) % this.tail.length;
		if (end >= count) return this.tail.subarray(end - count, end);
		const suffix = this.tail.subarray(end - count);
		return end === 0 ? suffix : Buffer.concat([suffix, this.tail.subarray(0, end)]);
	}

	async finish() {
		if ("stream" in this.log) this.log.stream.end();
		const log = "closed" in this.log ? await this.log.closed : this.log;
		return {
			modelPreview: this.preview(this.modelPreviewBytes),
			scriptPreview: this.preview(this.window.length),
			totalBytes: this.totalBytes,
			totalLines: this.totalBytes === 0 ? 0 : this.lineBreaks + (this.lastByteWasNewline ? 0 : 1),
			log,
			captureComplete: "full_output_path" in log && this.totalBytes <= this.limits.max_capture_bytes,
			binary: this.binary,
		};
	}

	/** 异常路径先释放文件流，再删除日志。调用方决定是否保留原始异常。 */
	async discard(): Promise<void> {
		if (!("stream" in this.log)) return;
		this.log.stream.destroy();
		if ("full_output_path" in await this.log.closed) await this.deleteLog();
	}

	async deleteLog(): Promise<void> {
		if ("path" in this.log) await rm(this.log.path, { force: true });
	}
}

function sanitizePathPart(value: string): string {
	const sanitized = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	return sanitized.length > 0 ? sanitized.slice(0, 96) : "unknown";
}

async function chmodForPlatform(target: string, mode: number): Promise<void> {
	if (process.platform !== "win32") {
		await chmod(target, mode);
		return;
	}
	try {
		await chmod(target, mode);
	} catch {
		// Windows 不提供完整 POSIX mode 语义，创建时的 mode 仍作为权限提示。
	}
}
