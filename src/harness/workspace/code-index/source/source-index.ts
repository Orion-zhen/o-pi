import type { Position, Range } from "vscode-languageserver-protocol";
import type { SourceRange } from "../types.ts";

/** 将 Tree-sitter/LSP 的 UTF-16 坐标转换为 UTF-8 范围，ASCII 文档无需字节偏移表。 */
export class SourceIndex {
	readonly #text: string;
	readonly #lineStarts: number[] = [0];
	readonly #charToByte: Uint32Array | undefined;

	constructor(text: string, check?: () => void) {
		check?.();
		this.#text = text;
		this.#charToByte = /[^\x00-\x7f]/u.test(text) ? new Uint32Array(text.length + 1) : undefined;
		let bytes = 0;
		let offset = 0;
		for (const character of text) {
			if ((offset & 0xfff) === 0) check?.();
			const code = character.charCodeAt(0);
			offset += character.length;
			if (this.#charToByte !== undefined) {
				bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : character.length === 2 ? 4 : 3;
				this.#charToByte[offset] = bytes;
				if (character.length === 2) this.#charToByte[offset - 1] = bytes;
			}
			if (code === 0x0a) this.#lineStarts.push(offset);
		}
	}

	byteForChar(offset: number): number {
		return this.#charToByte === undefined ? offset : this.#charToByte[offset] as number;
	}

	range(startChar: number, endChar: number): SourceRange {
		return {
			startLine: indexAtOrBefore(this.#lineStarts, startChar) + 1,
			endLine: indexAtOrBefore(this.#lineStarts, Math.max(startChar, endChar - 1)) + 1,
			startByte: this.byteForChar(startChar),
			endByte: this.byteForChar(endChar),
		};
	}

	/** 校验 LSP 范围，拒绝越过行尾或拆分代理对的位置。 */
	rangeForPositions(range: Range): SourceRange | undefined {
		const start = this.#charForPosition(range.start);
		const end = this.#charForPosition(range.end);
		return start === undefined || end === undefined || end < start ? undefined : this.range(start, end);
	}

	#charForPosition({ line, character }: Position): number | undefined {
		if (!Number.isSafeInteger(line) || !Number.isSafeInteger(character) || character < 0) return undefined;
		const start = this.#lineStarts[line];
		if (start === undefined) return undefined;
		const offset = start + character;
		if (offset > this.#lineEnd(line, start)) return undefined;
		const previous = this.#text.codePointAt(offset - 1);
		return previous !== undefined && previous > 0xffff ? undefined : offset;
	}

	/** 读取已校验的零基行，正文和结束字节均不含换行符。 */
	lineAt(line: number): { text: string; endByte: number } {
		const start = this.#lineStarts[line] as number;
		const end = this.#lineEnd(line, start);
		return { text: this.#text.slice(start, end), endByte: this.byteForChar(end) };
	}

	#lineEnd(line: number, start: number): number {
		const next = this.#lineStarts[line + 1];
		const end = next === undefined ? this.#text.length : next - 1;
		return end > start && this.#text.charCodeAt(end - 1) === 0x0d ? end - 1 : end;
	}

	/** 将本快照的 UTF-8 字节边界转换为 LSP 位置。 */
	positionForByte(byte: number): Position {
		const char = this.#charToByte === undefined ? byte : indexAtOrBefore(this.#charToByte, byte);
		const line = indexAtOrBefore(this.#lineStarts, char);
		return { line, character: char - (this.#lineStarts[line] as number) };
	}
}

/** 起点表从 0 开始，取不超过目标的最后一项。 */
function indexAtOrBefore(offsets: readonly number[] | Uint32Array, target: number): number {
	let low = 0;
	let high = offsets.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if ((offsets[middle] as number) <= target) low = middle + 1;
		else high = middle;
	}
	return low - 1;
}
