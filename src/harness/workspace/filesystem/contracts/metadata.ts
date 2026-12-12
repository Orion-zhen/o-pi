import type { DirectoryRef, ExistingRef, FileRef } from "./path.ts";
import type { FsResult } from "./result.ts";

export interface FileSnapshot {
	/** Stable identity of one filesystem object, independent of content changes. */
	readonly identity: string;
	/** Stable metadata stamp for one version of the object. */
	readonly version: string;
	readonly sizeBytes: number;
}

export function sameFileSnapshot(left: FileSnapshot, right: FileSnapshot): boolean {
	return left.identity === right.identity && left.version === right.version && left.sizeBytes === right.sizeBytes;
}

export interface DirectoryEntry {
	readonly ref: ExistingRef;
	readonly name: string;
	readonly linkTarget?: string;
}

export interface MetadataOperations {
	stat(ref: FileRef): Promise<FsResult<FileSnapshot>>;
	list(directory: DirectoryRef): Promise<FsResult<readonly DirectoryEntry[]>>;
}
