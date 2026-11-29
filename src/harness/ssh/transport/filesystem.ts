import { NativeFileSystemError, type NativeFileSystem, type NativeDirectoryEntry, type NativeMetadata, type NativeOpenFile, type NativeOperationOptions, type NativeAtomicReplaceOptions, type NativePathKind } from "../../filesystem/contracts/native.ts";
import { nativeSystemErrorCode } from "../../filesystem/kernel/native-error.ts";
import type { FileRequest } from "./protocol.ts";
import { RemoteOperationError, type SshSession } from "./session.ts";

export function remoteString(value: unknown): string {
	if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid remote path");
	return value;
}
function isKind(v: unknown): v is NativePathKind { return v === "file" || v === "directory" || v === "symlink" || v === "other"; }
function metadata(v: unknown): NativeMetadata {
	if (!v || typeof v !== "object" || !("kind" in v && isKind(v.kind) && "sizeBytes" in v && typeof v.sizeBytes === "number" && "mode" in v && typeof v.mode === "number"
		&& "modifiedAtMs" in v && typeof v.modifiedAtMs === "number" && "identity" in v && typeof v.identity === "string" && "version" in v && typeof v.version === "string")) throw new Error("Invalid remote metadata");
	return { kind: v.kind, sizeBytes: v.sizeBytes, mode: v.mode, modifiedAtMs: v.modifiedAtMs, identity: v.identity, version: v.version };
}

export class SshFileSystem implements NativeFileSystem {
	constructor(private readonly session: SshSession) {}
	private async call(request: FileRequest, signal?: AbortSignal, data?: (b: Buffer) => void) {
		return this.run(request[0], request[1], signal, () => this.session.request(request, data, signal));
	}
	private async run<T>(op: string, path: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
		if (signal?.aborted) throw new NativeFileSystemError("aborted", op, path);
		try {
			const result = await work();
			if (op === "list" || op === "read") signal?.throwIfAborted();
			return result;
		} catch (error) {
			if (signal?.aborted && error === signal.reason) throw new NativeFileSystemError("aborted", op, path, { cause: error });
			if (!(error instanceof RemoteOperationError) || error.code === null) throw error;
			const code = op === "read" && error.code === "ELOOP" ? "changed" : nativeSystemErrorCode(error.code);
			throw new NativeFileSystemError(code, op, path, { cause: error });
		}
	}
	async lstat(path: string, o?: NativeOperationOptions) { return metadata(await this.call(["lstat", path], o?.signal)); }
	async stat(path: string, o?: NativeOperationOptions) { return metadata(await this.call(["stat", path], o?.signal)); }
	async readlink(path: string, o?: NativeOperationOptions) { return remoteString(await this.call(["readlink", path], o?.signal)); }
	async realpath(path: string, o?: NativeOperationOptions) { return remoteString(await this.call(["realpath", path], o?.signal)); }
	async readdir(path: string, o?: NativeOperationOptions) {
		const entries: NativeDirectoryEntry[] = [];
		await this.call(["list", path], o?.signal, b => {
			const row: unknown = JSON.parse(b.toString());
			if (!row || typeof row !== "object" || !("name" in row) || !("kind" in row)) throw new Error("Invalid remote directory entry");
			const { name, kind } = row;
			if (typeof name !== "string" || !name || /[\/\0]/u.test(name) || name === "." || name === ".." || !isKind(kind)) throw new Error("Invalid remote directory entry");
			entries.push({ name, kind });
		});
		return entries;
	}
	async open(path: string, o?: NativeOperationOptions): Promise<NativeOpenFile> {
		const metadata = await this.lstat(path, o);
		if (metadata.kind !== "file") throw new NativeFileSystemError("changed", "open", path);
		return { metadata, read: (buf, offset, length, pos, ctx) => this.readVersion(path, metadata, buf, offset, length, pos, ctx), async close() {} };
	}
	async readVersion(path: string, metadata: NativeMetadata, buf: Uint8Array, offset: number, length: number, pos: number, ctx?: NativeOperationOptions) {
		const requested = Math.min(length, metadata.sizeBytes - pos);
		if (requested <= 0) return 0;
		let count = 0;
		await this.call(["read", path, metadata.version, pos, requested], ctx?.signal, bytes => {
			if (count + bytes.length > requested) throw new Error("Oversized remote read");
			buf.set(bytes, offset + count);
			count += bytes.length;
		});
		return count;
	}
	async read(path: string, o?: NativeOperationOptions) {
		const file = await this.open(path, o);
		const buf = Buffer.alloc(file.metadata.sizeBytes);
		return buf.subarray(0, await file.read(buf, 0, buf.length, 0, o));
	}
	async mkdirParents(path: string, o?: NativeOperationOptions) { await this.call(["mkdir", path], o?.signal); }
	atomicReplace<T>(path: string, bytes: Uint8Array, options: NativeAtomicReplaceOptions<T>) {
		return this.run("atomic-replace", path, options.signal, () => this.session.replaceFile(path, bytes, options));
	}
}
