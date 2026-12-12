import { constants, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import type { PreviewSource } from "../../contracts/native.ts";

export const previewOpenFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export function previewFileStat(s: BigIntStats) {
	return s.isFile() ? { sizeBytes: Number(s.size), version: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` } : null;
}

export async function openPreviewFile(file: string, signal: AbortSignal): Promise<PreviewSource | null> {
	signal.throwIfAborted();
	const handle = await open(file, previewOpenFlags);
	const metadata = async () => previewFileStat(await handle.stat({ bigint: true }));
	let stat;
	try {
		stat = await metadata();
	} catch (error) {
		await handle.close();
		throw error;
	}
	if (!stat) {
		await handle.close();
		return null;
	}
	const { sizeBytes: size, version } = stat;
	return {
		size, version,
		close: () => handle.close(),
		async read(position, length, signal) {
			signal.throwIfAborted();
			const bytes = Buffer.alloc(length);
			const { bytesRead } = await handle.read(bytes, 0, length, position);
			if ((await metadata())?.version !== version) throw new Error("文件在读取期间发生变化，请刷新预览。");
			return bytes.subarray(0, bytesRead);
		},
	};
}
