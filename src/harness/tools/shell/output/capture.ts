import type { CapturedPreview } from "../types.ts";
import type { ShellLimits } from "../runtime/config.ts";
import { SHELL_STRUCTURED_BYTES } from "./structured.ts";
import { decodeUtf8Prefix, takeTailBytes, trimLeadingUtf8Continuation } from "./utf8.ts";

/** 统计整个输出，内存中只保留固定大小的原始头尾窗口。 */
export class OutputWindow {
	private readonly modelPreviewBytes: number;
	private readonly window: Buffer;
	private readonly tail: Buffer;
	private totalBytes = 0;
	private lineBreaks = 0;
	private lastByteWasNewline = false;
	private binary = false;

	constructor(private readonly limits: ShellLimits) {
		const outputBudget = Math.max(limits.success_output_bytes, limits.failure_output_bytes);
		this.modelPreviewBytes = Math.max(outputBudget * 4, limits.live_output_bytes * 2);
		this.window = Buffer.alloc(Math.max(SHELL_STRUCTURED_BYTES, this.modelPreviewBytes));
		this.tail = this.window.subarray(this.window.length / 2);
	}

	append(data: Buffer): void {
		const offset = this.totalBytes;
		this.totalBytes += data.byteLength;
		for (const byte of data) {
			if (byte === 0x0a) this.lineBreaks += 1;
			else if (byte === 0x00) this.binary = true;
		}
		this.lastByteWasNewline = data[data.byteLength - 1] === 0x0a;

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

	result() {
		return {
			modelPreview: this.preview(this.modelPreviewBytes),
			scriptPreview: this.preview(this.window.length),
			totalBytes: this.totalBytes,
			totalLines: this.lineBreaks + (this.totalBytes > 0 && !this.lastByteWasNewline ? 1 : 0),
			binary: this.binary,
		};
	}
}
