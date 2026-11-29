import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readlinkSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, type BigIntStats, type Dirent } from "node:fs";
import posix, { dirname, join } from "node:path/posix";
import { relativePathWithin } from "../../filesystem/kernel/access-policy.ts";
import type { NativeDirectoryEntry, NativeMetadata, NativePathKind } from "../../filesystem/contracts/native.ts";
import type { FileRequest, Value } from "./protocol.ts";

interface StagedWrite {
	temporary: string;
	target: string;
	mode: number | null;
	fd: number | null;
	writeError?: unknown;
}

const stages = new Map<number, StagedWrite>();

export function openWrite(id: number, target: string, mode: number | null) {
	const temporary = join(dirname(target), ".pi-" + randomUUID());
	const fd = openSync(temporary, "wx", mode === null ? 0o666 : 0o600);
	stages.set(id, { target, mode, temporary, fd });
}

function kind(s: Pick<Dirent, "isDirectory" | "isFile" | "isSymbolicLink">): NativePathKind {
	return s.isSymbolicLink() ? "symlink" : s.isDirectory() ? "directory" : s.isFile() ? "file" : "other";
}
function metadata(s: BigIntStats): NativeMetadata {
	const identity = `${s.dev}:${s.ino}`;
	return { identity, kind: kind(s), mode: Number(s.mode & 0o7777n), sizeBytes: Number(s.size), modifiedAtMs: Number(s.mtimeMs),
		version: `${identity}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` };
}
function staged(id: number) {
	const stage = stages.get(id);
	if (!stage) throw new Error("Unknown write transaction");
	return stage;
}

/** 记录第一处磁盘错误并继续消费已在管道中的数据，在封存时一次性报告。 */
export function appendWrite(id: number, base64: string) {
	const stage = staged(id);
	if (stage.fd === null) throw new Error("Write transaction already sealed");
	if ("writeError" in stage) return;
	try { writeFileSync(stage.fd, Buffer.from(base64, "base64")); }
	catch (error) { stage.writeError = error; }
}

export function sealWrite(id: number) {
	const stage = staged(id);
	if (stage.fd === null) throw new Error("Write transaction already sealed");
	if ("writeError" in stage) throw stage.writeError;
	if (stage.mode !== null) fchmodSync(stage.fd, stage.mode);
	const fd = stage.fd;
	stage.fd = null;
	closeSync(fd);
}

export function finishWrite(id: number, commit: boolean) {
	const { fd, temporary, target } = staged(id);
	if (commit) {
		if (fd !== null) throw new Error("Unsealed write transaction");
		renameSync(temporary, target);
		stages.delete(id);
	} else {
		stages.delete(id);
		try { if (fd !== null) closeSync(fd); } finally { unlinkSync(temporary); }
	}
}

export function discardStages() {
	for (const id of stages.keys()) {
		try { finishWrite(id, false); } catch { /* 继续清理其余暂存文件。 */ }
	}
}

export async function fileRequest(request: FileRequest, data: (bytes: Buffer) => Promise<void>, signal?: AbortSignal): Promise<Value> {
	const path = request[1];
	switch (request[0]) {
		case "preview-version": case "preview-read": {
			const [, root, name] = request;
			if (posix.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
			const target = posix.resolve(root, name);
			if (relativePathWithin(root, target, posix) === undefined) throw new Error("文件路径超出当前工作区。");
			const resolved = realpathSync.native(target);
			if (relativePathWithin(root, resolved, posix) === undefined) throw new Error("文件路径超出当前工作区。");
			if (request[0] === "preview-read") return fileRequest(["read", resolved, request[3], request[4], request[5]], data, signal);
			const info = lstatSync(resolved, { bigint: true });
			return info.isFile() ? metadata(info).version : null;
		}
		case "stat": return metadata(statSync(path, { bigint: true }));
		case "lstat": return metadata(lstatSync(path, { bigint: true }));
		case "realpath": return realpathSync.native(path);
		case "readlink": return readlinkSync(path);
		case "mkdir": mkdirSync(path, { recursive: true }); break;
		case "list": {
			const dir = opendirSync(path);
			try {
				for (let e = dir.readSync(); e; e = dir.readSync()) {
					signal?.throwIfAborted();
					const entry: NativeDirectoryEntry = { name: e.name, kind: kind(e) };
					await data(Buffer.from(JSON.stringify(entry)));
				}
			} finally { dir.closeSync(); }
			break;
		}
		case "read": {
			const [, , version, offset, length] = request;
			const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
			try {
				const s = fstatSync(fd, { bigint: true });
				if (!s.isFile() || metadata(s).version !== version) throw Object.assign(new Error("File changed"), { code: "ESTALE" });
				const buf = Buffer.allocUnsafe(Math.min(32768, length));
				for (let count = 0; count < length;) {
					signal?.throwIfAborted();
					const n = readSync(fd, buf, 0, Math.min(buf.length, length - count), offset + count);
					if (!n) break;
					await data(buf.subarray(0, n)); count += n;
				}
				if (metadata(fstatSync(fd, { bigint: true })).version !== version) {
					throw Object.assign(new Error("File changed"), { code: "ESTALE" });
				}
			} finally { closeSync(fd); }
			break;
		}
	}
	return null;
}
