import type { ScannedLine } from "../contracts/content.ts";
import { fsSuccess, type FsResult } from "../contracts/result.ts";
import { decodeUtf8, utf8BomLength } from "./text.ts";

/** 按逻辑行解码连续字节块，坐标从去掉文件头 BOM 后的正文起算。 */
export class Utf8LineDecoder {
	private readonly segments: Uint8Array[] = [];
	private pendingCr = false;
	private line = 1;
	private byteStart = 0;

	constructor(private readonly path: string) {}

	*push(chunk: Uint8Array): Generator<FsResult<ScannedLine>> {
		let start = 0;
		if (this.pendingCr) {
			this.pendingCr = false;
			if (chunk[0] === 0x0a) start = 1;
			yield this.takeLine(1 + start);
		}
		for (let index = start; index < chunk.length; index++) {
			const byte = chunk[index];
			if (byte !== 0x0d && byte !== 0x0a) continue;
			if (index > start) this.segments.push(chunk.subarray(start, index));
			if (byte === 0x0d && index + 1 === chunk.length) {
				this.pendingCr = true;
				return;
			}
			const crlf = byte === 0x0d && chunk[index + 1] === 0x0a;
			if (crlf) index++;
			start = index + 1;
			yield this.takeLine(crlf ? 2 : 1);
		}
		if (start < chunk.length) this.segments.push(chunk.subarray(start));
	}

	finish(): FsResult<ScannedLine> | undefined {
		if (this.pendingCr) return this.takeLine(1);
		if (this.segments.length === 0) return;
		const last = this.takeLine(0);
		if (!last.ok || last.value.text !== "") return last;
	}

	private takeLine(terminatorBytes: number): FsResult<ScannedLine> {
		const first = this.segments[0];
		const bytes = this.segments.length === 1 && first !== undefined ? first : Buffer.concat(this.segments);
		this.segments.length = 0;
		const body = this.line === 1 ? bytes.subarray(utf8BomLength(bytes)) : bytes;
		const decoded = decodeUtf8(body, this.path);
		if (!decoded.ok) return decoded;
		const byteStart = this.byteStart;
		const byteEnd = byteStart + body.byteLength;
		this.byteStart = byteEnd + terminatorBytes;
		return fsSuccess({ line: this.line++, text: decoded.value, byteStart, byteEnd });
	}
}
