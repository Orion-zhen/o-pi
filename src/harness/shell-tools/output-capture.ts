import { once } from "node:events";
import { rmSync, type WriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { chmod, mkdir, open, rm } from "node:fs/promises";
import { shellOutputDirectory } from "../storage/paths.ts";
import { retainStoragePath } from "../storage/active.ts";
import path from "node:path";
import { finished } from "node:stream/promises";

import type { CapturedOutput, CapturedPreview } from "./types.ts";
import { decodeUtf8Prefix, takeTailBytes, trimLeadingUtf8Continuation } from "./utf8.ts";

export type CaptureLocation = { sessionId: string; toolCallId: string } | { temporary: true };

type CaptureOptions = CaptureLocation & {
	maxCaptureBytes: number;
	previewBytes: number;
}

type OpenLog = { path: string; stream: WriteStream; closed: Promise<CapturedOutput["log"]> };

function logFailure(error: unknown): { full_output_error: string } {
	return { full_output_error: error instanceof Error ? error.message : String(error) };
}

async function openCaptureLog(options: CaptureOptions): Promise<OpenLog> {
	let logPath: string;
	const temporary = "temporary" in options;
	if (temporary) {
		logPath = path.resolve(tmpdir(), "opi-output-" + randomUUID().replaceAll("-", ""));
	} else {
		const dir = path.join(shellOutputDirectory(), sanitizePathPart(options.sessionId));
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await chmodForPlatform(dir, 0o700);
		logPath = path.join(dir, `${sanitizePathPart(options.toolCallId)}.log`);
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
	private readonly head: Buffer;
	private readonly tail: Buffer;
	private totalBytes = 0;
	private capturedBytes = 0;
	private lineBreaks = 0;
	private lastByteWasNewline = false;
	private headLength = 0;
	private tailLength = 0;
	private tailWriteOffset = 0;
	private binary = false;

	private constructor(
		private readonly log: OpenLog | { full_output_error: string },
		private readonly maxCaptureBytes: number,
		previewBytes: number,
	) {
		const headLimit = Math.floor(previewBytes / 2);
		this.head = Buffer.alloc(headLimit);
		this.tail = Buffer.alloc(previewBytes - headLimit);
	}

	static async create(options: CaptureOptions): Promise<OutputCapture> {
		const log = await openCaptureLog(options).catch(logFailure);
		return new OutputCapture(log, options.maxCaptureBytes, options.previewBytes);
	}

	append(data: Buffer): void {
		if (data.byteLength === 0) return;
		this.totalBytes += data.byteLength;
		for (const byte of data) {
			if (byte === 0x0a) this.lineBreaks += 1;
			else if (byte === 0x00) this.binary = true;
		}
		this.lastByteWasNewline = data[data.byteLength - 1] === 0x0a;

		if ("stream" in this.log && !this.log.stream.destroyed && this.capturedBytes < this.maxCaptureBytes) {
			const remaining = this.maxCaptureBytes - this.capturedBytes;
			const chunk = data.byteLength <= remaining ? data : data.subarray(0, remaining);
			this.log.stream.write(chunk);
			this.capturedBytes += chunk.byteLength;
		}
		this.appendHead(data);
		this.appendTail(data);
	}

	/** 远端从管道主动拉取输出，磁盘较慢时可暂停读取；日志错误由 finish 返回。 */
	async waitForLog(): Promise<void> {
		if ("stream" in this.log && this.log.stream.writableNeedDrain && !this.log.stream.destroyed) {
			await once(this.log.stream, "drain").catch(() => {});
		}
	}

	liveText(maxBytes: number): string {
		const tail = this.orderedTail();
		const bytes = this.totalBytes <= tail.byteLength ? tail : trimLeadingUtf8Continuation(tail);
		return takeTailBytes(decodeUtf8Prefix(bytes), maxBytes);
	}

	async finish(): Promise<CapturedOutput> {
		if ("stream" in this.log) this.log.stream.end();
		const log = "closed" in this.log ? await this.log.closed : this.log;
		return {
			preview: this.preview(),
			totalBytes: this.totalBytes,
			totalLines: this.totalBytes === 0 ? 0 : this.lineBreaks + (this.lastByteWasNewline ? 0 : 1),
			log,
			captureComplete: "full_output_path" in log && this.capturedBytes === this.totalBytes,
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

	private appendHead(data: Buffer): void {
		const copied = Math.min(this.head.byteLength - this.headLength, data.byteLength);
		data.copy(this.head, this.headLength, 0, copied);
		this.headLength += copied;
	}

	private appendTail(data: Buffer): void {
		const capacity = this.tail.byteLength;
		if (data.byteLength >= capacity) {
			data.copy(this.tail, 0, data.byteLength - capacity);
			this.tailLength = capacity;
			this.tailWriteOffset = 0;
			return;
		}
		const firstLength = Math.min(data.byteLength, capacity - this.tailWriteOffset);
		data.copy(this.tail, this.tailWriteOffset, 0, firstLength);
		if (firstLength < data.byteLength) data.copy(this.tail, 0, firstLength);
		this.tailWriteOffset = (this.tailWriteOffset + data.byteLength) % capacity;
		this.tailLength = Math.min(capacity, this.tailLength + data.byteLength);
	}

	private orderedTail(): Buffer {
		if (this.tailLength < this.tail.byteLength) return this.tail.subarray(0, this.tailLength);
		if (this.tailWriteOffset === 0) return this.tail;
		return Buffer.concat([this.tail.subarray(this.tailWriteOffset), this.tail.subarray(0, this.tailWriteOffset)]);
	}

	private preview(): CapturedPreview {
		const head = this.head.subarray(0, this.headLength);
		const tail = this.orderedTail();
		const omittedBytes = this.totalBytes - head.byteLength - tail.byteLength;
		if (omittedBytes > 0) return { kind: "split", head, tail, omittedBytes };
		return { kind: "complete", bytes: Buffer.concat([head, tail.subarray(-omittedBytes)]) };
	}
}

/** 从共享原始窗口投影更小的模型窗口，不改变原来的截断与压缩语义。 */
export function limitCapturedPreview(preview: CapturedPreview, maxBytes: number): CapturedPreview {
	if (preview.kind === "complete" && preview.bytes.byteLength <= maxBytes) return preview;
	const headBytes = Math.floor(maxBytes / 2);
	const tailBytes = maxBytes - headBytes;
	const sourceHead = preview.kind === "complete" ? preview.bytes : preview.head;
	const sourceTail = preview.kind === "complete" ? preview.bytes : preview.tail;
	const total = preview.kind === "complete" ? preview.bytes.byteLength : preview.head.byteLength + preview.tail.byteLength + preview.omittedBytes;
	const head = sourceHead.subarray(0, headBytes);
	const tail = sourceTail.subarray(-tailBytes);
	return { kind: "split", head, tail, omittedBytes: total - head.byteLength - tail.byteLength };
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
