import path from "node:path";
import {
	sameFileSnapshot,
	type ByteContent,
	type ContentOperations,
	type FileSnapshot,
	type ReadOptions,
	type ScannedLine,
	type TextContent,
} from "../contracts/content.ts";
import type { FileRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsResult } from "../contracts/result.ts";
import { mapNativeError } from "../kernel/native-error.ts";
import type { NativePathIdentity, WorkspaceNamespace } from "../kernel/namespace.ts";
import type { NativeMetadata, NativeOpenFile } from "../contracts/native.ts";
import { Utf8LineDecoder } from "./line-decoder.ts";
import { contentHash, decodeText } from "./text.ts";

const READ_CHUNK_BYTES = 64 * 1024;

/** 文件元数据、稳定读取和流式扫描共用本次调用的路径空间。 */
export class WorkspaceContentService implements ContentOperations {
	constructor(private readonly namespace: WorkspaceNamespace) {}

	async stat(ref: FileRef): Promise<FsResult<FileSnapshot>> {
		const identity = this.namespace.identityFor(ref);
		if (!identity.ok) return identity;
		try {
			const metadata = await this.namespace.native.stat(identity.value.nativePath, this.namespace.context);
			if (metadata.kind !== "file") {
				return fsFailure({ code: "not-file", message: "Path is not a regular file.", path: ref.displayPath });
			}
			return fsSuccess(metadata);
		} catch (error) {
			return fsFailure(mapNativeError(error, ref.displayPath));
		}
	}

	async readBytes(file: FileRef, options: ReadOptions): Promise<FsResult<ByteContent>> {
		const loaded = await readStableFile(this.namespace, file, options);
		return loaded.ok ? fsSuccess(toByteContent(loaded.value.bytes)) : loaded;
	}

	async readText(file: FileRef, options: ReadOptions): Promise<FsResult<TextContent>> {
		const loaded = await this.readBytes(file, options);
		if (!loaded.ok) return loaded;
		return decodeText(loaded.value, file.displayPath);
	}

	async *scanLines(file: FileRef, snapshot: FileSnapshot): AsyncGenerator<FsResult<ScannedLine>> {
		const { context } = this.namespace;
		const { signal } = context;
		const { displayPath } = file;
		const opened = await openValidatedFile(this.namespace, file);
		if (!opened.ok) { yield opened; return; }
		const { handle, metadata: before } = opened.value;
		if (!sameFileSnapshot(before, snapshot)) {
			await closeQuietly(handle);
			yield changedDuringRead(displayPath, "scan");
			return;
		}
		// 生成器暂停在 yield 时，取消也要立即关句柄。关闭结果由 finally 接收。
		let closing: Promise<void> | undefined;
		const onAbort = () => {
			closing = handle.close();
			void closing.catch(() => {});
		};
		signal.addEventListener("abort", onAbort, { once: true });
		let position = 0;
		const lines = new Utf8LineDecoder(displayPath);
		try {
			while (true) {
				signal.throwIfAborted();
				const buffer = new Uint8Array(readBufferSize(position, before.sizeBytes, READ_CHUNK_BYTES));
				const bytesRead = await handle.read(buffer, 0, buffer.byteLength, position, context);
				if (bytesRead === 0) break;
				position += bytesRead;
				for (const line of lines.push(buffer.subarray(0, bytesRead))) {
					yield line;
					if (!line.ok) return;
					signal.throwIfAborted();
				}
			}

			const last = lines.finish();
			if (last !== undefined) {
				yield last;
				if (!last.ok) return;
			}
			const stable = await revalidateOpenedFile(this.namespace, file, opened.value, { operation: "scan", version: before.version });
			if (!stable.ok) yield stable;
		} catch (error) {
			yield fsFailure(signal.aborted
				? { code: "aborted", message: "Operation aborted.", path: displayPath }
				: mapNativeError(error, displayPath));
		} finally {
			signal.removeEventListener("abort", onAbort);
			await (closing ?? handle.close());
		}
	}
}

interface StableFile {
	readonly bytes: Uint8Array;
	readonly metadata: NativeMetadata;
}

interface OpenedFile {
	readonly handle: NativeOpenFile;
	readonly identity: NativePathIdentity;
	readonly metadata: NativeMetadata;
}

/** 普通读取与修改快照共用同一条稳定读取链，句柄在所有退出路径上关闭。 */
export async function readStableFile(namespace: WorkspaceNamespace, file: FileRef, options: ReadOptions): Promise<FsResult<StableFile>> {
	const opened = await openValidatedFile(namespace, file);
	if (!opened.ok) return opened;
	const { handle } = opened.value;
	let outcome: FsResult<StableFile> | undefined;
	try {
		outcome = await readSnapshot(namespace, file, opened.value, options);
	} catch (error) {
		outcome = fsFailure(mapNativeError(error, file.displayPath));
	} finally {
		try {
			await handle.close();
		} catch (error) {
			// 未知异常也必须先关闭句柄，且关闭失败不能覆盖原始失败。
			if (outcome?.ok === true) outcome = fsFailure(mapNativeError(error, file.displayPath));
		}
	}
	return outcome;
}

async function readSnapshot(
	namespace: WorkspaceNamespace,
	file: FileRef,
	opened: OpenedFile,
	{ expectedSnapshot, maxBytes }: ReadOptions,
): Promise<FsResult<StableFile>> {
	const { handle, metadata } = opened;
	if (expectedSnapshot && !sameFileSnapshot(metadata, expectedSnapshot)) return changedDuringRead(file.displayPath, "read");
	if (metadata.sizeBytes > maxBytes) return tooLarge(file.displayPath, maxBytes, metadata.sizeBytes);

	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const buffer = new Uint8Array(readBufferSize(total, metadata.sizeBytes, Math.min(READ_CHUNK_BYTES, maxBytes - total + 1)));
		const bytesRead = await handle.read(buffer, 0, buffer.byteLength, total, namespace.context);
		if (bytesRead === 0) break;
		total += bytesRead;
		if (total > maxBytes) return tooLarge(file.displayPath, maxBytes, total);
		chunks.push(buffer.subarray(0, bytesRead));
	}
	const stable = await revalidateOpenedFile(namespace, file, opened, { operation: "read", version: metadata.version });
	return stable.ok ? fsSuccess({ bytes: concatChunks(chunks, total), metadata }) : stable;
}

function toByteContent(bytes: Uint8Array): ByteContent {
	return { bytes, hash: contentHash(bytes), sizeBytes: bytes.byteLength };
}

async function openValidatedFile(namespace: WorkspaceNamespace, file: FileRef): Promise<FsResult<OpenedFile>> {
	const resolved = namespace.identityFor(file);
	if (!resolved.ok) return resolved;
	const identity = resolved.value;
	let handle: NativeOpenFile;
	try {
		handle = await namespace.native.open(identity.nativePath, namespace.context);
	} catch (error) {
		const fresh = await namespace.resolveExistingPath(identity.namespacePath, true);
		if (!fresh.ok) return fresh;
		return nativeChanged(error)
			? changedDuringRead(file.displayPath, "read")
			: fsFailure(mapNativeError(error, file.displayPath));
	}
	try {
		const validated = await revalidateOpenedFile(namespace, file, { identity, handle });
		if (!validated.ok) {
			await closeQuietly(handle);
			return validated;
		}
		return fsSuccess({ handle, identity, metadata: validated.value });
	} catch (error) {
		await closeQuietly(handle);
		return fsFailure(mapNativeError(error, file.displayPath));
	}
}

async function revalidateOpenedFile(
	namespace: WorkspaceNamespace,
	file: FileRef,
	{ identity: expected, handle }: Pick<OpenedFile, "identity" | "handle">,
	completed?: { operation: "read" | "scan"; version: string },
): Promise<FsResult<NativeMetadata>> {
	const operation = completed?.operation ?? "read";
	const fresh = await namespace.resolveExistingPath(expected.namespacePath, true);
	if (!fresh.ok) {
		const { code } = fresh.error;
		if (code === "not-found" || code === "not-file" || (completed && code === "changed-during-read")) {
			return changedDuringRead(file.displayPath, operation);
		}
		return fresh;
	}
	const { ref, identity, metadata } = fresh.value;
	if (ref.kind !== "file" || path.relative(identity.canonicalPath, expected.canonicalPath) !== ""
		|| path.relative(identity.nativePath, expected.nativePath) !== "") return changedDuringRead(file.displayPath, operation);
	if (handle.metadata.kind !== "file") {
		return fsFailure({ code: "not-file", message: "Path is not a regular file.", path: file.displayPath });
	}
	if (handle.metadata.identity !== metadata.identity || (completed && metadata.version !== completed.version)) {
		return changedDuringRead(file.displayPath, operation);
	}
	return fsSuccess(metadata);
}

function readBufferSize(position: number, sizeHint: number, budget: number): number {
	if (position < sizeHint) return Math.max(1, Math.min(budget, sizeHint - position));
	if (position === sizeHint) return 1;
	return Math.max(1, budget);
}

function nativeChanged(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "changed";
}

function changedDuringRead(displayPath: string, operation: "read" | "scan"): FsResult<never> {
	return fsFailure({
		code: "changed-during-read",
		message: `File changed while it was being ${operation === "read" ? "read" : "scanned"}.`,
		path: displayPath,
	});
}

function tooLarge(displayPath: string, limit: number, size: number): FsResult<never> {
	return fsFailure({
		code: "too-large",
		message: "File exceeds the configured byte limit.",
		path: displayPath,
		details: { limit, size },
	});
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}

async function closeQuietly(handle: NativeOpenFile): Promise<void> {
	try {
		await handle.close();
	} catch {
		// 保留原始操作错误。
	}
}
