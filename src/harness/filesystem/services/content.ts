import type {
	ByteContent,
	ReadOptions,
	ContentOperations,
	LineScan,
	ScannedLine,
	TextContent,
} from "../contracts/content.ts";
import type { FileSnapshot } from "../contracts/metadata.ts";
import type { FileRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsOperationContext, type FsResult } from "../contracts/result.ts";
import { mapNativeError } from "../kernel/native-error.ts";
import type { NativePathIdentity, WorkspaceNamespaceBridge } from "../kernel/namespace.ts";
import type {
	NativeFileSystem,
	NativeMetadata,
	NativeOpenFile,
} from "../contracts/native.ts";
import { Utf8LineDecoder } from "./line-decoder.ts";
import { contentHash, decodeText } from "./text.ts";
import { nativeIdentity } from "./ref.ts";

const READ_CHUNK_BYTES = 64 * 1024;

/** Bounded, stable content access over guarded filesystem refs. */
export class WorkspaceContentService implements ContentOperations {
	constructor(
		private readonly native: NativeFileSystem,
		private readonly bridge: WorkspaceNamespaceBridge,
		private readonly context: FsOperationContext,
	) {}

	async readBytes(file: FileRef, options: ReadOptions): Promise<FsResult<ByteContent>> {
		const loaded = await readStableFile(this.native, this.bridge, file, this.context, options);
		return loaded.ok ? fsSuccess(toByteContent(loaded.value.bytes)) : loaded;
	}

	async readText(file: FileRef, options: ReadOptions): Promise<FsResult<TextContent>> {
		const loaded = await this.readBytes(file, options);
		if (!loaded.ok) return loaded;
		return decodeText(loaded.value, file.displayPath);
	}

	async scanLines(file: FileRef, snapshot: FileSnapshot): Promise<FsResult<LineScan>> {
		const context = this.context;
		const identity = nativeIdentity(this.bridge, file);
		if (!identity.ok) return identity;
		const opened = await openValidatedFile(this.native, this.bridge, file, identity.value, context);
		if (!opened.ok) return opened;
		const { handle, metadata: before } = opened.value;
		if (!sameSnapshot(before, snapshot)) {
			await closeQuietly(handle);
			return changedDuringRead(file.displayPath, "scan");
		}
		return fsSuccess(new NativeLineScan(this.bridge, file, handle, before, identity.value, context));
	}
}

class NativeLineScan implements LineScan {
	private stopped = false;
	private aborted = false;
	private closePromise: Promise<void> | undefined;
	private readonly onAbort = () => {
		this.aborted = true;
		void this.closeHandle().catch(() => { /* Iterator cleanup owns close failures. */ });
	};

	constructor(
		private readonly bridge: WorkspaceNamespaceBridge,
		private readonly file: FileRef,
		private readonly handle: NativeOpenFile,
		private readonly before: NativeMetadata,
		private readonly identity: NativePathIdentity,
		private readonly context: FsOperationContext,
	) {
		if (context.signal.aborted) this.onAbort();
		else context.signal.addEventListener("abort", this.onAbort, { once: true });
	}

	[Symbol.asyncIterator](): AsyncIterator<FsResult<ScannedLine>> {
		return this.iterate();
	}

	async close(): Promise<void> {
		this.stopped = true;
		this.context.signal.removeEventListener("abort", this.onAbort);
		await this.closeHandle();
	}

	private closeHandle(): Promise<void> {
		this.closePromise ??= this.handle.close();
		return this.closePromise;
	}

	private isAborted(): boolean {
		return this.aborted || this.context.signal.aborted;
	}

	private async *iterate(): AsyncGenerator<FsResult<ScannedLine>> {
		const displayPath = this.file.displayPath;
		let position = 0;
		const lines = new Utf8LineDecoder(displayPath);
		let yieldedAbort = false;
		try {
			if (this.isAborted()) {
				yieldedAbort = true;
				yield fsFailure({ code: "aborted", message: "Operation aborted.", path: displayPath });
				return;
			}
			while (!this.stopped) {
				if (this.isAborted()) {
					yieldedAbort = true;
					yield fsFailure({ code: "aborted", message: "Operation aborted.", path: displayPath });
					return;
				}
				const buffer = new Uint8Array(readBufferSize(position, this.before.sizeBytes, READ_CHUNK_BYTES));
				const bytesRead = await this.handle.read(buffer, 0, buffer.byteLength, position, this.context);
				if (bytesRead === 0) break;
				position += bytesRead;
				for (const line of lines.push(buffer.subarray(0, bytesRead))) {
					yield line;
					if (!line.ok) return;
				}
			}

			if (this.stopped) return;
			const last = lines.finish();
			if (last !== undefined) {
				yield last;
				if (!last.ok || this.stopped) return;
			}
			const stable = await verifyStable(this.bridge, this.file, this.handle.metadata, this.identity, this.before);
			if (!stable.ok) yield stable;
			else if (!stable.value) yield changedDuringRead(displayPath, "scan");
		} catch (error) {
			if (!yieldedAbort && this.isAborted()) {
				yield fsFailure({ code: "aborted", message: "Operation aborted.", path: displayPath });
			} else if (!yieldedAbort) yield fsFailure(mapNativeError(error, displayPath));
		} finally {
			try {
				await this.close();
			} catch {
				// The handle is already leaving scope; a close failure cannot be represented after early return.
			}
		}
	}
}

interface StableFile {
	readonly bytes: Uint8Array;
	readonly metadata: NativeMetadata;
}

/** 普通读取与修改快照共用同一条稳定读取链，句柄在所有退出路径上关闭。 */
export async function readStableFile(
	native: NativeFileSystem,
	bridge: WorkspaceNamespaceBridge,
	file: FileRef,
	context: FsOperationContext,
	options: ReadOptions,
): Promise<FsResult<StableFile>> {
	const identity = nativeIdentity(bridge, file);
	if (!identity.ok) return identity;
	const opened = await openValidatedFile(native, bridge, file, identity.value, context);
	if (!opened.ok) return opened;
	const { handle, metadata } = opened.value;
	let outcome: FsResult<StableFile> | undefined;
	try {
		if (options.expectedSnapshot !== undefined && !sameSnapshot(metadata, options.expectedSnapshot)) {
			outcome = changedDuringRead(file.displayPath, "read");
		} else if (metadata.sizeBytes > options.maxBytes) {
			outcome = tooLarge(file.displayPath, options.maxBytes, metadata.sizeBytes);
		} else {
			const loaded = await readHandleBytes(handle, options.maxBytes, metadata.sizeBytes, context, file.displayPath);
			if (!loaded.ok) outcome = loaded;
			else {
				const stable = await verifyStable(bridge, file, handle.metadata, identity.value, metadata);
				outcome = !stable.ok ? stable : stable.value
					? fsSuccess({ bytes: loaded.value, metadata })
					: changedDuringRead(file.displayPath, "read");
			}
		}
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

async function readHandleBytes(
	handle: NativeOpenFile,
	maxBytes: number,
	sizeHint: number,
	context: FsOperationContext,
	displayPath: string,
): Promise<FsResult<Uint8Array>> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const buffer = new Uint8Array(readBufferSize(total, sizeHint, Math.min(READ_CHUNK_BYTES, maxBytes - total + 1)));
		const bytesRead = await handle.read(buffer, 0, buffer.byteLength, total, context);
		if (bytesRead === 0) break;
		total += bytesRead;
		if (total > maxBytes) return tooLarge(displayPath, maxBytes, total);
		chunks.push(buffer.subarray(0, bytesRead));
	}
	return fsSuccess(concatChunks(chunks, total));
}

function toByteContent(bytes: Uint8Array): ByteContent {
	return { bytes, hash: contentHash(bytes), sizeBytes: bytes.byteLength };
}

async function openValidatedFile(
	native: NativeFileSystem,
	bridge: WorkspaceNamespaceBridge,
	file: FileRef,
	identity: NativePathIdentity,
	context: FsOperationContext,
): Promise<FsResult<{ readonly handle: NativeOpenFile; readonly metadata: NativeMetadata }>> {
	let handle: NativeOpenFile;
	try {
		handle = await native.open(identity.nativePath, context);
	} catch (error) {
		const fresh = await bridge.revalidateExisting(file);
		if (!fresh.ok) return fresh;
		return nativeChanged(error)
			? changedDuringRead(file.displayPath, "read")
			: fsFailure(mapNativeError(error, file.displayPath));
	}
	try {
		const validated = await revalidateOpenedFile(bridge, file, identity, handle.metadata);
		if (!validated.ok) {
			await closeQuietly(handle);
			return validated;
		}
		return fsSuccess({ handle, metadata: validated.value });
	} catch (error) {
		await closeQuietly(handle);
		return fsFailure(mapNativeError(error, file.displayPath));
	}
}

async function revalidateOpenedFile(
	bridge: WorkspaceNamespaceBridge,
	file: FileRef,
	expected: NativePathIdentity,
	openedMetadata: NativeMetadata,
): Promise<FsResult<NativeMetadata>> {
	const fresh = await bridge.revalidateExisting(file);
	if (!fresh.ok) {
		return fresh.error.code === "not-found" || fresh.error.code === "not-file"
			? changedDuringRead(file.displayPath, "read")
			: fresh;
	}
	if (
		fresh.value.ref.kind !== "file"
		|| bridge.pathApi.relative(fresh.value.identity.canonicalPath, expected.canonicalPath) !== ""
		|| bridge.pathApi.relative(fresh.value.identity.nativePath, expected.nativePath) !== ""
	) return changedDuringRead(file.displayPath, "read");
	if (openedMetadata.kind !== "file") {
		return fsFailure({ code: "not-file", message: "Path is not a regular file.", path: file.displayPath });
	}
	if (fresh.value.metadata.kind !== "file" || openedMetadata.identity !== fresh.value.metadata.identity) {
		return changedDuringRead(file.displayPath, "read");
	}
	return fsSuccess(fresh.value.metadata);
}

async function verifyStable(
	bridge: WorkspaceNamespaceBridge,
	file: FileRef,
	openedMetadata: NativeMetadata,
	identity: NativePathIdentity,
	before: NativeMetadata,
): Promise<FsResult<boolean>> {
	const after = await revalidateOpenedFile(bridge, file, identity, openedMetadata);
	if (!after.ok) return after.error.code === "changed-during-read" ? fsSuccess(false) : after;
	return fsSuccess(sameVersion(before, after.value));
}

function readBufferSize(position: number, sizeHint: number, budget: number): number {
	if (position < sizeHint) return Math.max(1, Math.min(budget, sizeHint - position));
	if (position === sizeHint) return 1;
	return Math.max(1, budget);
}

function sameVersion(left: NativeMetadata, right: NativeMetadata): boolean {
	return left.kind === right.kind && left.version === right.version;
}

function sameSnapshot(metadata: NativeMetadata, expected: FileSnapshot): boolean {
	return metadata.identity === expected.identity
		&& metadata.version === expected.version
		&& metadata.sizeBytes === expected.sizeBytes;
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
	if (chunks.length === 1) return chunks[0]?.slice() ?? new Uint8Array(0);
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
		// The primary operation error is authoritative.
	}
}
