import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync, statSync, type BigIntStats, type Dirent } from "node:fs";
import posix from "node:path/posix";
import { relativePathWithin } from "../harness/filesystem/kernel/access-policy.ts";
import type { NativeDirectoryEntry, NativeMetadata, NativePathKind } from "../harness/filesystem/contracts/native.ts";
import type { FileRequest, Value } from "./protocol.ts";

type Output = (bytes: Buffer) => Promise<void>;

function kind(s: Pick<Dirent, "isDirectory" | "isFile" | "isSymbolicLink">): NativePathKind {
	return s.isSymbolicLink() ? "symlink" : s.isDirectory() ? "directory" : s.isFile() ? "file" : "other";
}
function metadata(s: BigIntStats): NativeMetadata {
	const identity = `${s.dev}:${s.ino}`;
	return { identity, kind: kind(s), mode: Number(s.mode & 0o7777n), sizeBytes: Number(s.size), modifiedAtMs: Number(s.mtimeMs),
		version: `${identity}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` };
}

function previewPath(root: string, name: string): string {
	if (posix.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
	const target = posix.resolve(root, name);
	if (relativePathWithin(root, target, posix) === undefined) throw new Error("文件路径超出当前工作区。");
	const resolved = realpathSync.native(target);
	if (relativePathWithin(root, resolved, posix) === undefined) throw new Error("文件路径超出当前工作区。");
	return resolved;
}

async function readVersionedFile(path: string, version: string, offset: number, length: number, output: Output, signal: AbortSignal) {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	function verifyVersion() {
		const stats = fstatSync(fd, { bigint: true });
		if (!stats.isFile() || metadata(stats).version !== version) throw Object.assign(new Error("File changed"), { code: "ESTALE" });
	}
	try {
		verifyVersion();
		const buf = Buffer.allocUnsafe(Math.min(32768, length));
		for (let count = 0; count < length;) {
			signal.throwIfAborted();
			const n = readSync(fd, buf, 0, Math.min(buf.length, length - count), offset + count);
			if (!n) break;
			await output(buf.subarray(0, n));
			count += n;
		}
		verifyVersion();
	} finally { closeSync(fd); }
}

export async function fileRequest(root: string, request: FileRequest, output: Output, signal: AbortSignal): Promise<Value> {
	const path = request[1];
	switch (request[0]) {
		case "preview-stat": return metadata(lstatSync(previewPath(root, path), { bigint: true }));
		case "preview-read": case "read": {
			const [op, , version, offset, length] = request;
			await readVersionedFile(op === "preview-read" ? previewPath(root, path) : path, version, offset, length, output, signal);
			break;
		}
		case "stat": return metadata(statSync(path, { bigint: true }));
		case "lstat": return metadata(lstatSync(path, { bigint: true }));
		case "realpath": return realpathSync.native(path);
		case "list": {
			const dir = opendirSync(path);
			try {
				for (let e = dir.readSync(); e; e = dir.readSync()) {
					signal.throwIfAborted();
					const entry: NativeDirectoryEntry = { name: e.name, kind: kind(e) };
					await output(Buffer.from(JSON.stringify(entry)));
				}
			} finally { dir.closeSync(); }
			break;
		}
	}
	return null;
}
