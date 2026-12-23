import { lstat, opendir } from "node:fs/promises";
import type { NativeDirectoryEntry } from "../harness/workspace/filesystem/contracts/native.ts";
import { pathKind } from "../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { openPreviewFile, previewFileStat, stalePreview } from "../harness/workspace/filesystem/platform/node/preview-file.ts";

export async function regularFileStat(file: string) {
	return previewFileStat(await lstat(file, { bigint: true }));
}

export async function readVersionedFile(file: string, version: string, offset: number, length: number, signal: AbortSignal) {
	const source = await openPreviewFile(file, signal);
	try {
		if (source?.version !== version) throw stalePreview();
		return await source.read(offset, length, signal);
	} finally { await source?.close(); }
}

export async function* listDirectory(path: string): AsyncGenerator<NativeDirectoryEntry> {
	for await (const entry of await opendir(path)) yield { name: entry.name, kind: pathKind(entry) };
}
