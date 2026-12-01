import { NativeFileSystemError, type NativeDirectoryEntry, type NativeOperationOptions, type NativePathKind } from "../../filesystem/contracts/native.ts";
import { nativeSystemErrorCode } from "../../filesystem/kernel/native-error.ts";
import { hasPathSeparator } from "../../filesystem/kernel/access-policy.ts";
import type { PreviewFileStat } from "../protocol.ts";
import { RemoteOperationError, type RemoteSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

function isKind(v: unknown): v is NativePathKind { return v === "file" || v === "directory" || v === "symlink" || v === "other"; }

export class RemoteFileSystem {
	constructor(private readonly session: RemoteSession, private readonly paths: typeof import("node:path")) {}
	private async call<T>(op: "realpath" | "list", path: string, signal: AbortSignal | undefined, run: () => Promise<T>) {
		if (signal?.aborted) throw new NativeFileSystemError("aborted", op, path);
		try {
			const result = await run();
			if (op === "list") signal?.throwIfAborted();
			return result;
		} catch (error) {
			if (signal?.aborted && error === signal.reason) throw new NativeFileSystemError("aborted", op, path, { cause: error });
			if (!(error instanceof RemoteOperationError) || error.code === null) throw error;
			throw new NativeFileSystemError(nativeSystemErrorCode(error.code), op, path, { cause: error });
		}
	}
	async previewStat(name: string, signal: AbortSignal): Promise<PreviewFileStat | null> {
		const value = await this.session.request(["preview-stat", name], undefined, signal);
		signal.throwIfAborted();
		if (value === null) return null;
		if (typeof value !== "object" || !("sizeBytes" in value && typeof value.sizeBytes === "number" && "version" in value && typeof value.version === "string")) {
			throw new Error("Invalid remote preview stat");
		}
		return { sizeBytes: value.sizeBytes, version: value.version };
	}
	async readPreview(name: string, version: string, position: number, length: number, signal: AbortSignal) {
		const { bytes } = await this.session.collect(["preview-read", name, version, position, length], length, signal);
		signal.throwIfAborted();
		return bytes;
	}
	async realpath(path: string, { signal }: NativeOperationOptions = {}) {
		const value = await this.call("realpath", path, signal, () => this.session.request(["realpath", path], undefined, signal));
		return readRemoteAbsolutePath(value, this.paths);
	}
	async readdir(path: string, { signal }: NativeOperationOptions = {}) {
		const entries: NativeDirectoryEntry[] = [];
		const add = (row: unknown) => {
			if (!row || typeof row !== "object" || !("name" in row) || !("kind" in row)) throw new Error("Invalid remote directory entry");
			const { name, kind } = row;
			if (typeof name !== "string" || !name || name.includes("\0") || hasPathSeparator(name, this.paths) || name === "." || name === ".." || !isKind(kind)) throw new Error("Invalid remote directory entry");
			entries.push({ name, kind });
		};
		await this.call("list", path, signal, () => this.session.records(["list", path], 64 * 1024, add, signal));
		return entries;
	}
}
