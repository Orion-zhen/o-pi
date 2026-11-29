import { lstat } from "node:fs/promises";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { BoundedFileReadError, readBoundedFile } from "../filesystem/kernel/read-bounded-file.ts";

export interface ProjectText {
	path: string;
	content: string;
}

const native = new NodeNativeFileSystem();
export const PROJECT_RESOURCE_MAX_BYTES = 1024 * 1024;

/** 发现后可能有进程替换或原地修改资源。只返回同一版本的普通文件。 */
export async function readProjectResource(file: string): Promise<Buffer> {
	const before = await lstat(file, { bigint: true });
	if (!before.isFile()) throw new BoundedFileReadError(`Not a regular workspace resource: ${file}`);
	const bytes = await readBoundedFile(native, file, {
		maxBytes: PROJECT_RESOURCE_MAX_BYTES,
		tooLarge: `Workspace resource exceeds 1 MiB: ${file}`,
		incomplete: `Workspace resource changed while reading: ${file}`,
	});
	const after = await lstat(file, { bigint: true });
	if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.ctimeNs !== after.ctimeNs || before.mtimeNs !== after.mtimeNs) {
		throw new BoundedFileReadError(`Workspace resource changed while reading: ${file}`);
	}
	return bytes;
}

export async function readProjectResourceText(file: string): Promise<string> {
	return new TextDecoder().decode(await readProjectResource(file));
}
