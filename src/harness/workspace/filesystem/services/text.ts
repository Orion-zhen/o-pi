import { createHash } from "node:crypto";

import type {
	ByteContent,
	ScannedLine,
	TextContent,
} from "../contracts/content.ts";
import { fsFailure, fsSuccess, type FsResult } from "../contracts/result.ts";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function contentHash(bytes: Uint8Array): string {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function decodeUtf8(bytes: Uint8Array, path: string): FsResult<string> {
	if (bytes.includes(0)) {
		return fsFailure({ code: "binary", message: "Binary content is not supported.", path });
	}
	try {
		return fsSuccess(decoder.decode(bytes));
	} catch {
		return fsFailure({ code: "invalid-utf8", message: "Content is not valid UTF-8.", path });
	}
}

export function decodeText({ bytes, hash, sizeBytes }: ByteContent, path: string): FsResult<TextContent> {
	const bomBytes = utf8BomLength(bytes);
	const decoded = decodeUtf8(bytes.subarray(bomBytes), path);
	if (!decoded.ok) return decoded;
	return fsSuccess({ text: decoded.value, hash, sizeBytes, hasBom: bomBytes !== 0 });
}

/** 在已稳定读取的正文上复用 streaming scan 的 logical-line 与 UTF-8 坐标语义。 */
export function* scannedTextLines(text: string): Generator<ScannedLine> {
	if (text.length === 0) return;
	let line = 1;
	let startChar = 0;
	let startByte = 0;
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (char !== "\r" && char !== "\n") continue;
		const terminatorChars = char === "\r" && text[index + 1] === "\n" ? 2 : 1;
		const lineText = text.slice(startChar, index);
		const byteLength = Buffer.byteLength(lineText);
		yield {
			line,
			text: lineText,
			byteStart: startByte,
			byteEnd: startByte + byteLength,
		};
		line += 1;
		startChar = index + terminatorChars;
		startByte += byteLength + terminatorChars;
		index += terminatorChars - 1;
	}
	if (startChar < text.length) {
		const lineText = text.slice(startChar);
		yield {
			line,
			text: lineText,
			byteStart: startByte,
			byteEnd: startByte + Buffer.byteLength(lineText),
		};
	}
}

export function utf8BomLength(bytes: Uint8Array): number {
	return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
}
