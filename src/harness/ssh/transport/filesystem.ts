import { NativeFileSystemError, type NativeDirectoryEntry, type NativeMetadata, type NativeOpenFile, type NativeOperationOptions, type NativePathKind } from "../../filesystem/contracts/native.ts";
import { nativeSystemErrorCode } from "../../filesystem/kernel/native-error.ts";
import { hasPathSeparator } from "../../filesystem/kernel/access-policy.ts";
import type { FileRequest } from "../../../remote-worker/protocol.ts";
import { RemoteOperationError, type SshSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

function isKind(v: unknown): v is NativePathKind { return v === "file" || v === "directory" || v === "symlink" || v === "other"; }
function metadata(v: unknown): NativeMetadata {
	if (!v || typeof v !== "object" || !("kind" in v && isKind(v.kind) && "sizeBytes" in v && typeof v.sizeBytes === "number" && "mode" in v && typeof v.mode === "number"
		&& "modifiedAtMs" in v && typeof v.modifiedAtMs === "number" && "identity" in v && typeof v.identity === "string" && "version" in v && typeof v.version === "string")) throw new Error("Invalid remote metadata");
	return { kind: v.kind, sizeBytes: v.sizeBytes, mode: v.mode, modifiedAtMs: v.modifiedAtMs, identity: v.identity, version: v.version };
}

export class SshFileSystem {
	constructor(private readonly session: SshSession, private readonly paths: typeof import("node:path")) {}
	private async call(request: FileRequest, signal?: AbortSignal, data?: (b: Buffer) => void) {
		const [op, path] = request;
		if (signal?.aborted) throw new NativeFileSystemError("aborted", op, path);
		try {
			const result = await this.session.request(request, data, signal);
			if (op === "list" || op === "read") signal?.throwIfAborted();
			return result;
		} catch (error) {
			if (signal?.aborted && error === signal.reason) throw new NativeFileSystemError("aborted", op, path, { cause: error });
			if (!(error instanceof RemoteOperationError) || error.code === null) throw error;
			const code = op === "read" && error.code === "ELOOP" ? "changed" : nativeSystemErrorCode(error.code);
			throw new NativeFileSystemError(code, op, path, { cause: error });
		}
	}
	async previewStat(name: string, signal: AbortSignal) {
		const value = await this.session.request(["preview-stat", name], undefined, signal);
		signal.throwIfAborted();
		return metadata(value);
	}
	async readPreview(name: string, version: string, position: number, length: number, signal: AbortSignal) {
		const { bytes } = await this.session.collect(["preview-read", name, version, position, length], length, signal);
		signal.throwIfAborted();
		return bytes;
	}
	async lstat(path: string, o?: NativeOperationOptions) { return metadata(await this.call(["lstat", path], o?.signal)); }
	async stat(path: string, o?: NativeOperationOptions) { return metadata(await this.call(["stat", path], o?.signal)); }
	async realpath(path: string, o?: NativeOperationOptions) { return readRemoteAbsolutePath(await this.call(["realpath", path], o?.signal), this.paths); }
	async readdir(path: string, o?: NativeOperationOptions) {
		const entries: NativeDirectoryEntry[] = [];
		await this.call(["list", path], o?.signal, b => {
			const row: unknown = JSON.parse(b.toString());
			if (!row || typeof row !== "object" || !("name" in row) || !("kind" in row)) throw new Error("Invalid remote directory entry");
			const { name, kind } = row;
			if (typeof name !== "string" || !name || name.includes("\0") || hasPathSeparator(name, this.paths) || name === "." || name === ".." || !isKind(kind)) throw new Error("Invalid remote directory entry");
			entries.push({ name, kind });
		});
		return entries;
	}
	async open(path: string, o?: NativeOperationOptions): Promise<NativeOpenFile> {
		const metadata = await this.lstat(path, o);
		if (metadata.kind !== "file") throw new NativeFileSystemError("changed", "open", path);
		return { metadata, read: (buf, offset, length, pos, ctx) => this.readVersion(path, metadata, buf, offset, length, pos, ctx), async close() {} };
	}
	private async readVersion(path: string, metadata: NativeMetadata, buf: Uint8Array, offset: number, length: number, pos: number, ctx?: NativeOperationOptions) {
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
}
