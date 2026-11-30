import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { opendir } from "node:fs/promises";
import paths from "node:path";
import { previewFileStat, previewOpenFlags } from "../harness/filesystem/platform/node/preview-file.ts";
import { resolveNativeInputPath } from "../harness/filesystem/kernel/access-policy.ts";
import type { NativeDirectoryEntry } from "../harness/filesystem/contracts/native.ts";
import { ATTACHMENT_MAX_BYTES, type PreviewFileStat } from "../harness/ssh/protocol.ts";

type Output = (bytes: Buffer) => Promise<void>;

export function regularFileStat(file: string): PreviewFileStat | null {
	return previewFileStat(lstatSync(file, { bigint: true }));
}

export async function readVersionedFile(path: string, version: string, offset: number, length: number, output: Output, signal: AbortSignal) {
	const fd = openSync(path, previewOpenFlags);
	function verifyVersion() {
		const stat = previewFileStat(fstatSync(fd, { bigint: true }));
		if (!stat || stat.version !== version) throw Object.assign(new Error("File changed"), { code: "ESTALE" });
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

export async function listDirectory(path: string, json: (entry: NativeDirectoryEntry) => Promise<void>, signal: AbortSignal) {
	for await (const entry of await opendir(path)) {
		signal.throwIfAborted();
		const kind = entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
		await json({ name: entry.name, kind });
	}
}
