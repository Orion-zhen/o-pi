import type { ResolvedReadRange } from "../../../platform/text/read-ranges.ts";
import type { ReadSuccess } from "./types.ts";

export interface TextSlice {
	readonly content: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly truncated: boolean;
}

export function describeText(text: string) {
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
	return { totalLines, newline };
}

/** 保留行终止符。单行大于整个字节预算时返回 undefined。 */
export function sliceText(text: string, range: ResolvedReadRange, maxLines: number, maxBytes: number): TextSlice | undefined {
	let start = 0;
	for (let line = 1; line < range.start; line++) start = lineEnd(text, start);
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
	return { content: text.slice(start, end), startLine: range.start, endLine: line - 1, truncated: line <= range.end };
}

function lineEnd(text: string, start: number): number {
	for (let index = start; index < text.length; index++) {
		if (text[index] === "\r") return text[index + 1] === "\n" ? index + 2 : index + 1;
		if (text[index] === "\n") return index + 1;
	}
	return text.length;
}
