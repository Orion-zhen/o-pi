import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
	lstat,
	mkdir,
	open,
	readFile,
	readdir,
	readlink,
	realpath,
	rename,
	stat,
	unlink,
	type FileHandle,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
	NativeFileSystemError, type NativeAtomicReplaceOptions, type NativeDirectoryEntry, type NativeFileSystem,
	type NativeMetadata, type NativeOpenFile, type NativeOperationOptions, type NativePathKind,
} from "../../contracts/native.ts";
import { isNativeError } from "../../kernel/native-error.ts";
import { embeddedDocument, requireWritablePath } from "./embedded-documents.ts";

const WINDOWS_IO_ATTEMPTS = 6;
const WINDOWS_TRANSIENT_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

export function directoryExists(pathname: string, signal?: AbortSignal): Promise<boolean> {
	return runNative("stat", pathname, signal, async () => {
		try { return (await stat(pathname)).isDirectory(); }
		catch (error) {
			if (isNativeError(error, "not-found") || isNativeError(error, "not-directory")) return false;
			throw error;
		}
	});
}

export class NodeNativeFileSystem implements NativeFileSystem {
	async lstat(pathname: string, options: NativeOperationOptions = {}): Promise<NativeMetadata> {
		return runNative("lstat", pathname, options.signal, async () => metadataFromStats(await lstat(pathname, { bigint: true }), pathname));
	}

	async stat(pathname: string, options: NativeOperationOptions = {}): Promise<NativeMetadata> {
		return runNative("stat", pathname, options.signal, async () => metadataFromStats(await stat(pathname, { bigint: true }), pathname));
	}

	async realpath(pathname: string, options: NativeOperationOptions = {}): Promise<string> {
		return runNative("realpath", pathname, options.signal, async () => embeddedDocument(pathname) !== undefined ? pathname : realpath(pathname));
	}

	async readdir(pathname: string, options: NativeOperationOptions = {}): Promise<readonly NativeDirectoryEntry[]> {
		return runNative("readdir", pathname, options.signal, async () => {
			const entries = await readdir(pathname, { withFileTypes: true });
			return entries.map((entry) => ({ name: entry.name, kind: kindFromDirent(entry) }));
		});
	}

	async readlink(pathname: string, options: NativeOperationOptions = {}): Promise<string> {
		return runNative("readlink", pathname, options.signal, () => readlink(pathname));
	}

	async read(pathname: string, options: NativeOperationOptions = {}): Promise<Uint8Array> {
		return runNative("read", pathname, options.signal, () => readFile(pathname, { signal: options.signal }));
	}

	async open(pathname: string, options: NativeOperationOptions = {}): Promise<NativeOpenFile> {
		const document = embeddedDocument(pathname);
		if (document === null) throw new NativeFileSystemError("is-directory", "open", pathname);
		if (document !== undefined) return openEmbeddedDocument(pathname, document, await this.lstat(pathname, options));
		return runNative("open", pathname, options.signal, async () => {
			const before = await lstat(pathname, { bigint: true });
			const beforeMetadata = metadataFromStats(before);
			if (beforeMetadata.kind === "symlink") throw new NativeFileSystemError("changed", "open", pathname);
			let handle: FileHandle | undefined;
			try {
				// Windows has no portable O_NOFOLLOW; the lstat/fstat identity sandwich rejects swaps before any read.
				const flags = process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
				handle = await open(pathname, flags);
				const openedMetadata = metadataFromStats(await handle.stat({ bigint: true }));
				const afterMetadata = metadataFromStats(await lstat(pathname, { bigint: true }));
				if (!sameIdentity(beforeMetadata, openedMetadata) || !sameIdentity(openedMetadata, afterMetadata)) {
					throw new NativeFileSystemError("changed", "open", pathname);
				}
				// 资源所有权转移前检查取消；转移后由调用方负责关闭，避免 runNative 丢失已打开 handle。
				throwIfAborted(options.signal, "open", pathname);
				const result = new NodeNativeOpenFile(handle, pathname, openedMetadata);
				handle = undefined;
				return result;
			} finally {
				if (handle !== undefined) await closeIgnoringError(handle);
			}
		}, false);
	}

	async atomicReplace<TCommit>(
		pathname: string,
		bytes: Uint8Array,
		options: NativeAtomicReplaceOptions<TCommit>,
	): Promise<TCommit> {
		return await runNative("atomic-replace", pathname, options.signal, async () => {
			requireWritablePath(pathname, "atomic-replace");
			const temporary = await createTemporaryFile(pathname, options.mode);
			try {
				try {
					await temporary.handle.writeFile(bytes, { signal: options.signal });
					if (options.mode !== undefined) await temporary.handle.chmod(options.mode & 0o7777);
				} finally {
					await temporary.handle.close();
				}
				throwIfAborted(options.signal, "atomic-replace", pathname);
				const commitResult = await options.beforeCommit();
				throwIfAborted(options.signal, "atomic-replace", pathname);
				await renameWithWindowsRetry(temporary.path, pathname, options.signal);
				return commitResult;
			} catch (error) {
				try {
					await unlinkTemporaryWithWindowsRetry(temporary.path);
				} catch {
					// The write, validation, cancellation, or rename failure is authoritative.
				}
				throw error;
			}
		}, false);
	}

	async mkdirParents(pathname: string, options: NativeOperationOptions = {}): Promise<void> {
		await runNative("mkdir", pathname, options.signal, async () => {
			requireWritablePath(pathname, "mkdir");
			await mkdir(pathname, { recursive: true });
		}, false);
	}
}

function openEmbeddedDocument(pathname: string, blob: Blob, metadata: NativeMetadata): NativeOpenFile {
	return {
		metadata,
		read: (buffer, offset, length, position, { signal } = {}) => runNative("read", pathname, signal, async () => {
			const bytes = new Uint8Array(await blob.slice(position, position + length).arrayBuffer());
			buffer.set(bytes, offset);
			return bytes.length;
		}),
		async close() {},
	};
}

class NodeNativeOpenFile implements NativeOpenFile {
	constructor(
		private readonly handle: FileHandle,
		private readonly path: string,
		readonly metadata: NativeMetadata,
	) {}

	async read(
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number,
		options: NativeOperationOptions = {},
	): Promise<number> {
		return runNative("read", this.path, options.signal, async () => {
			const result = await this.handle.read(buffer, offset, length, position);
			return result.bytesRead;
		});
	}

	close(): Promise<void> {
		return this.handle.close();
	}
}

async function createTemporaryFile(destination: string, mode: number | undefined): Promise<{ readonly path: string; readonly handle: FileHandle }> {
	const temporaryPath = path.join(path.dirname(destination), `.pi-${randomUUID()}.tmp`);
	const handle = await open(
		temporaryPath,
		constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
		mode ?? 0o666,
	);
	return { path: temporaryPath, handle };
}

async function renameWithWindowsRetry(source: string, destination: string, signal: AbortSignal | undefined): Promise<void> {
	// Windows scanners can briefly hold a closed temp or destination; retry without unlinking the destination.
	const attempts = process.platform === "win32" ? WINDOWS_IO_ATTEMPTS : 1;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		throwIfAborted(signal, "rename", destination);
		try {
			await rename(source, destination);
			return;
		} catch (error) {
			if (attempt + 1 === attempts || !WINDOWS_TRANSIENT_CODES.has(nodeErrorCode(error) ?? "")) throw error;
			await delay(10 * 2 ** attempt, undefined, { signal });
		}
	}
}

async function unlinkTemporaryWithWindowsRetry(pathname: string): Promise<void> {
	const attempts = process.platform === "win32" ? WINDOWS_IO_ATTEMPTS : 1;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			await unlink(pathname);
			return;
		} catch (error) {
			const code = nodeErrorCode(error);
			if (code === "ENOENT") return;
			if (attempt + 1 === attempts || !WINDOWS_TRANSIENT_CODES.has(code ?? "")) throw error;
			await delay(10 * 2 ** attempt);
		}
	}
}

async function closeIgnoringError(handle: FileHandle): Promise<void> {
	try {
		await handle.close();
	} catch {
		// The open/identity failure is authoritative.
	}
}

async function runNative<T>(
	operation: string,
	pathname: string,
	signal: AbortSignal | undefined,
	run: () => Promise<T>,
	checkAfter = true,
): Promise<T> {
	throwIfAborted(signal, operation, pathname);
	const result = await run();
	if (checkAfter) throwIfAborted(signal, operation, pathname);
	return result;
}

function throwIfAborted(signal: AbortSignal | undefined, operation: string, pathname: string): void {
	if (signal?.aborted === true) throw new NativeFileSystemError("aborted", operation, pathname, { cause: signal.reason });
}

function nodeErrorCode(error: unknown): string | undefined {
	return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function metadataFromStats(info: {
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
	dev: bigint;
	ino: bigint;
	mode: bigint;
	size: bigint;
	mtimeMs: bigint;
	ctimeMs: bigint;
}, pathname?: string): NativeMetadata {
	// Bun 内嵌条目的 dev 和 ino 均为 0，按路径区分搜索快照。
	const identity = pathname !== undefined && embeddedDocument(pathname) !== undefined ? pathname : `${info.dev}:${info.ino}`;
	return {
		kind: info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "other",
		sizeBytes: Number(info.size),
		modifiedAtMs: Number(info.mtimeMs),
		identity,
		mode: Number(info.mode & 0o7777n),
		version: `${identity}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
	};
}

function sameIdentity(left: NativeMetadata, right: NativeMetadata): boolean {
	return left.kind === right.kind && left.identity === right.identity;
}

function kindFromDirent(entry: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): NativePathKind {
	if (entry.isSymbolicLink()) return "symlink";
	if (entry.isDirectory()) return "directory";
	if (entry.isFile()) return "file";
	return "other";
}
