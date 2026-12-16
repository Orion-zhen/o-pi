import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { opendir } from "node:fs/promises";
import { previewFileStat, previewOpenFlags } from "../harness/workspace/filesystem/platform/node/preview-file.ts";
import type { NativeDirectoryEntry } from "../harness/workspace/filesystem/contracts/native.ts";
import type { PreviewFileStat } from "../harness/workspace/remote/protocol.ts";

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

export async function* listDirectory(path: string): AsyncGenerator<NativeDirectoryEntry> {
	for await (const entry of await opendir(path)) {
		const kind = entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
		yield { name: entry.name, kind };
	}
}
