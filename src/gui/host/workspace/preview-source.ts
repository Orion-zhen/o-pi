import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { workspacePath, type localWorktree, type Worktree } from "./workspace-path.ts";

export interface PreviewSource {
	size: number;
	version: string;
	read(position: number, length: number, signal: AbortSignal): Promise<Uint8Array>;
	close(): Promise<void>;
}

export async function openPreviewSource(tree: Worktree, name: string, signal: AbortSignal): Promise<PreviewSource | null> {
	if (!("host" in tree)) return openLocalPreview(tree, name, signal);
	const { native } = tree;
	const stat = await native.previewStat(name, signal);
	if (stat.kind !== "file") return null;
	return { size: stat.sizeBytes, version: stat.version,
		read: (position, length, signal) => native.readPreview(name, stat.version, position, length, signal),
		async close() {} };
}

export async function openLocalPreview(tree: ReturnType<typeof localWorktree>, name: string, signal: AbortSignal): Promise<PreviewSource | null> {
	const file = await workspacePath(tree, name);
	signal.throwIfAborted();
	const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	const metadata = async () => {
		const s = await handle.stat({ bigint: true });
		return { file: s.isFile(), size: Number(s.size), version: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("-") };
	};
	try {
		const { file, size, version } = await metadata();
		if (file) return { size, version, close: () => handle.close(), async read(position, length, signal) {
			signal.throwIfAborted();
			const bytes = Buffer.alloc(length);
			const { bytesRead } = await handle.read(bytes, 0, length, position);
			if ((await metadata()).version !== version) throw new Error("文件在读取期间发生变化，请刷新预览。");
			return bytes.subarray(0, bytesRead);
		} };
	} catch (error) { await handle.close(); throw error; }
	await handle.close();
	return null;
}
