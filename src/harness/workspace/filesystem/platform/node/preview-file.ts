import { constants, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import type { PreviewSource } from "../../contracts/native.ts";

const previewOpenFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export function stalePreview() {
	return Object.assign(new Error("文件在读取期间发生变化，请刷新预览。"), { code: "ESTALE" });
}

export function previewFileStat(s: BigIntStats) {
	return s.isFile() ? { sizeBytes: Number(s.size), version: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` } : null;
}

export async function openPreviewFile(file: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const handle = await open(file, previewOpenFlags);
	const metadata = async () => previewFileStat(await handle.stat({ bigint: true }));
	let stat;
	try { stat = await metadata(); }
	finally { if (!stat) await handle.close(); }
	if (!stat) return null;
	const { sizeBytes: size, version } = stat;
	return {
		size, version,
		close: () => handle.close(),
		async read(position, length, signal) {
			const bytes = Buffer.allocUnsafe(length);
			let count = 0;
			while (count < length) {
				signal.throwIfAborted();
				const { bytesRead } = await handle.read(bytes, count, length - count, position + count);
				if (!bytesRead) break;
				count += bytesRead;
			}
			if ((await metadata())?.version !== version) throw stalePreview();
			return bytes.subarray(0, count);
		},
	} satisfies PreviewSource;
}
