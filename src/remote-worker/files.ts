import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { opendir } from "node:fs/promises";
import paths from "node:path";
import { relativePathWithin, resolveNativeInputPath } from "../harness/filesystem/kernel/access-policy.ts";
import type { NativeDirectoryEntry } from "../harness/filesystem/contracts/native.ts";
import { ATTACHMENT_MAX_BYTES, type PreviewFileStat } from "./protocol.ts";

type Output = (bytes: Buffer) => Promise<void>;

function fileVersion(s: BigIntStats): string {
	return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}

function regularFileStat(file: string): PreviewFileStat | null {
	const s = lstatSync(file, { bigint: true });
	return s.isFile() ? { sizeBytes: Number(s.size), version: fileVersion(s) } : null;
}

function previewPath(root: string, name: string): string {
	if (paths.isAbsolute(name)) throw new Error("文件路径必须相对当前工作区。");
	const target = paths.resolve(root, name);
	if (relativePathWithin(root, target, paths) === undefined) throw new Error("文件路径超出当前工作区。");
	const resolved = realpathSync.native(target);
	if (relativePathWithin(root, resolved, paths) === undefined) throw new Error("文件路径超出当前工作区。");
	return resolved;
}

async function readVersionedFile(path: string, version: string, offset: number, length: number, output: Output, signal: AbortSignal) {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	function verifyVersion() {
		const stats = fstatSync(fd, { bigint: true });
		if (!stats.isFile() || fileVersion(stats) !== version) throw Object.assign(new Error("File changed"), { code: "ESTALE" });
	}
	try {
		verifyVersion();
		const buf = Buffer.allocUnsafe(Math.min(32768, length));
		let count = 0;
		while (count < length) {
			signal.throwIfAborted();
			const n = readSync(fd, buf, 0, Math.min(buf.length, length - count), offset + count);
			if (!n) break;
			await output(buf.subarray(0, n));
			count += n;
		}
		verifyVersion();
		return count;
	} finally { closeSync(fd); }
}

export async function readAttachment(root: string, home: string, input: string, output: Output, signal: AbortSignal) {
	const name = resolveNativeInputPath(root, input, home, paths);
	const file = realpathSync.native(name);
	const stat = regularFileStat(file);
	if (!stat) throw new Error(`Not a regular attachment: ${name}`);
	const { sizeBytes, version } = stat;
	if (sizeBytes > ATTACHMENT_MAX_BYTES) throw new Error(`Attachment exceeds 32 MiB: ${name}`);
	if (await readVersionedFile(file, version, 0, sizeBytes, output, signal) !== sizeBytes) throw new Error(`Incomplete attachment: ${name}`);
	return name;
}

export function previewStat(root: string, name: string) {
	return regularFileStat(previewPath(root, name));
}

export async function readPreview(root: string, name: string, version: string, offset: number, length: number, output: Output, signal: AbortSignal) {
	await readVersionedFile(previewPath(root, name), version, offset, length, output, signal);
}

export async function listDirectory(path: string, json: (entry: NativeDirectoryEntry) => Promise<void>, signal: AbortSignal) {
	for await (const entry of await opendir(path)) {
		signal.throwIfAborted();
		const kind = entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
		await json({ name: entry.name, kind });
	}
}
