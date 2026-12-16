import type { ResolvedReadRange } from "../../../platform/text/read-ranges.ts";
import type { ReadSuccess } from "./types.ts";

export interface TextSlice {
	readonly content: string;
	readonly bytes: number;
	readonly startLine: number;
	readonly endLine: number;
	readonly truncated: boolean;
}

export function textSource(text: string) {
	let totalLines = 0;
	let newline: ReadSuccess["newline"] = "none";
	let end = 0;
	while (end < text.length) {
		end = lineEnd(text, end);
		totalLines++;
		if (text[end - 1] === "\r") newline = "mixed";
		else if (text[end - 1] === "\n") {
			const kind = text[end - 2] === "\r" ? "crlf" : "lf";
			newline = newline === "none" || newline === kind ? kind : "mixed";
		}
	}
	// 范围已经排序合并。重算同一范围的预算时复用起点，后续范围只向前定位。
	let start = 0;
	let startLine = 1;
	function slice(range: ResolvedReadRange, maxLines: number, maxBytes: number): TextSlice | undefined {
		while (startLine < range.start) {
			start = lineEnd(text, start);
			startLine++;
		}
		let end = start;
		let line = range.start;
		let bytes = 0;
		while (line <= range.end && line - range.start < maxLines && bytes < maxBytes) {
			const next = lineEnd(text, end);
			const size = Buffer.byteLength(text.slice(end, next));
			if (size > maxBytes) return undefined;
			if (bytes + size > maxBytes) break;
			bytes += size;
			end = next;
			line++;
		}
		return { content: text.slice(start, end), bytes, startLine, endLine: line - 1, truncated: line <= range.end };
	}
	return { totalLines, newline, slice };
}

function lineEnd(text: string, start: number): number {
	for (let index = start; index < text.length; index++) {
		if (text[index] === "\r") return text[index + 1] === "\n" ? index + 2 : index + 1;
		if (text[index] === "\n") return index + 1;
	}
	return text.length;
}
