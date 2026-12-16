import type { FileRef } from "./path.ts";
import type { FsResult } from "./result.ts";

export interface FileSnapshot {
	/** 标识同一文件系统对象，不随内容变化。 */
	readonly identity: string;
	/** 区分同一对象的不同版本。 */
	readonly version: string;
	readonly sizeBytes: number;
}

export function sameFileSnapshot(left: FileSnapshot, right: FileSnapshot): boolean {
	return left.identity === right.identity && left.version === right.version && left.sizeBytes === right.sizeBytes;
}

export interface ContentVersion {
	readonly hash: string;
	readonly sizeBytes: number;
}

export interface ByteContent extends ContentVersion {
	readonly bytes: Uint8Array;
}

export interface TextContent extends ContentVersion {
	readonly text: string;
	readonly hasBom: boolean;
}

export interface ReadOptions {
	readonly maxBytes: number;
	/** Requires the opened file to equal this caller-captured snapshot before reading begins. */
	readonly expectedSnapshot?: FileSnapshot;
}

export interface ScannedLine {
	readonly line: number;
	/** Logical line text without its line terminator. */
	readonly text: string;
	/** 相对已解码 TextContent.text 的 UTF-8 位置，不包含 BOM 和行终止符。 */
	readonly byteStart: number;
	readonly byteEnd: number;
}

export interface ContentOperations {
	stat(file: FileRef): Promise<FsResult<FileSnapshot>>;
	readBytes(file: FileRef, options: ReadOptions): Promise<FsResult<ByteContent>>;
	readText(file: FileRef, options: ReadOptions): Promise<FsResult<TextContent>>;
	scanLines(file: FileRef, snapshot: FileSnapshot): AsyncIterable<FsResult<ScannedLine>>;
}
