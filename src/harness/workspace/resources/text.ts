import type { BigIntStats } from "node:fs";
import { lstat } from "node:fs/promises";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { BoundedFileReadError, readBoundedFile } from "../filesystem/kernel/read-bounded-file.ts";

export interface ProjectText {
	path: string;
	content: string;
}

const native = new NodeNativeFileSystem();
export const PROJECT_RESOURCE_MAX_BYTES = 1024 * 1024;

export function projectResourceVersion(stat: BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`;
}

/** 发现后可能有进程替换或原地修改资源。只返回同一版本的普通文件。 */
export async function readProjectResource(file: string) {
	const before = await lstat(file, { bigint: true });
	if (!before.isFile()) throw new BoundedFileReadError(`Not a regular workspace resource: ${file}`);
	const bytes = await readBoundedFile(native, file, {
		maxBytes: PROJECT_RESOURCE_MAX_BYTES,
		tooLarge: `Workspace resource exceeds 1 MiB: ${file}`,
		incomplete: `Workspace resource changed while reading: ${file}`,
	});
	const after = await lstat(file, { bigint: true });
	if (projectResourceVersion(before) !== projectResourceVersion(after)) {
		throw new BoundedFileReadError(`Workspace resource changed while reading: ${file}`);
	}
	return { bytes, stat: after };
}

export async function readProjectResourceText(file: string): Promise<string> {
	return new TextDecoder().decode((await readProjectResource(file)).bytes);
}
