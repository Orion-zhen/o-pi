import type { NativeFileSystem } from "../filesystem/contracts/native.ts";
import { readBoundedFile } from "../filesystem/kernel/read-bounded-file.ts";

export interface ProjectText {
	path: string;
	content: string;
}

export async function readProjectResourceText(fs: Pick<NativeFileSystem, "open">, file: string): Promise<string> {
	const bytes = await readBoundedFile(fs, file, {
		maxBytes: 1024 * 1024,
		tooLarge: `Workspace resource exceeds 1 MiB: ${file}`,
		incomplete: `Workspace resource changed while reading: ${file}`,
	});
	return new TextDecoder().decode(bytes);
}
