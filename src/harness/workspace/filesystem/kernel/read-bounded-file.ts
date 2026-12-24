import type { NodeNativeFileSystem } from "../platform/node/native-filesystem.ts";

export class BoundedFileReadError extends Error {}

/** 以同一打开句柄的大小为准，先检查上限，再读满并关闭。 */
export async function readBoundedFile(
	fs: Pick<NodeNativeFileSystem, "open">,
	path: string,
	options: { maxBytes: number; tooLarge: string; incomplete: string },
): Promise<Buffer> {
	const handle = await fs.open(path);
	try {
		const size = handle.metadata.sizeBytes;
		if (size > options.maxBytes) throw new BoundedFileReadError(options.tooLarge);
		const bytes = Buffer.alloc(size);
		for (let offset = 0; offset < size;) {
			const count = await handle.read(bytes, offset, size - offset, offset);
			if (count === 0) throw new BoundedFileReadError(options.incomplete);
			offset += count;
		}
		return bytes;
	} finally {
		await handle.close();
	}
}
