import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { Worktree } from "./workspace-path.ts";

export interface PreviewSource {
	file: boolean;
	size: number;
	version: string;
	read(position: number, length: number, signal: AbortSignal): Promise<Uint8Array>;
	close(): Promise<void>;
}
export async function openPreviewSource(workspace: Worktree, file: string, signal: AbortSignal): Promise<PreviewSource> {
	signal.throwIfAborted();
	if ("host" in workspace) {
		const stat = await workspace.native.lstat(file, { signal });
		return { file: stat.kind === "file", size: stat.sizeBytes, version: stat.version,
			async read(position, length, signal) {
				const bytes = Buffer.alloc(length);
				const count = await workspace.native.readVersion(file, stat, bytes, 0, length, position, { signal });
				return bytes.subarray(0, count);
			}, async close() {} };
	}
	const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	const metadata = async () => {
		const s = await handle.stat({ bigint: true });
		return { file: s.isFile(), size: Number(s.size), version: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("-") };
	};
	try {
		const stat = await metadata();
		return { ...stat, close: () => handle.close(), async read(position, length, signal) {
			signal.throwIfAborted();
			const bytes = Buffer.alloc(length);
			const { bytesRead } = await handle.read(bytes, 0, length, position);
			if ((await metadata()).version !== stat.version) throw new Error("文件在读取期间发生变化，请刷新预览。");
			return bytes.subarray(0, bytesRead);
		} };
	} catch (error) { await handle.close(); throw error; }
}
