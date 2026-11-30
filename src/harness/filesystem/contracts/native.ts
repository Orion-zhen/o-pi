export type NativePathKind = "file" | "directory" | "symlink" | "other";

export interface NativeMetadata {
	readonly kind: NativePathKind;
	readonly sizeBytes: number;
	readonly modifiedAtMs: number;
	/** 文件对象标识，不随内容变化。 */
	readonly identity: string;
	/** 替换文件时保留的权限位。 */
	readonly mode: number;
	/** 用于检测文件变化的元数据版本。 */
	readonly version: string;
}

export interface NativeDirectoryEntry {
	readonly name: string;
	readonly kind: NativePathKind;
}

export interface NativeOperationOptions {
	readonly signal?: AbortSignal;
}

export interface NativeAtomicReplaceOptions<TCommit> extends NativeOperationOptions {
	readonly mode?: number;
	/** 临时文件关闭后、重命名前调用。 */
	readonly beforeCommit: () => Promise<TCommit>;
}

export interface PreviewSource {
	readonly size: number;
	readonly version: string;
	read(position: number, length: number, signal: AbortSignal): Promise<Uint8Array>;
	close(): Promise<void>;
}

export interface NativeOpenFile {
	/** 不跟随符号链接，后续读取须对应此元数据标识的文件。 */
	readonly metadata: NativeMetadata;
	read(buffer: Uint8Array, offset: number, length: number, position: number, options?: NativeOperationOptions): Promise<number>;
	close(): Promise<void>;
}

export interface NativeFileSystem {
	lstat(path: string, options?: NativeOperationOptions): Promise<NativeMetadata>;
	stat(path: string, options?: NativeOperationOptions): Promise<NativeMetadata>;
	realpath(path: string, options?: NativeOperationOptions): Promise<string>;
	readdir(path: string, options?: NativeOperationOptions): Promise<readonly NativeDirectoryEntry[]>;
	readlink(path: string, options?: NativeOperationOptions): Promise<string>;
	read(path: string, options?: NativeOperationOptions): Promise<Uint8Array>;
	open(path: string, options?: NativeOperationOptions): Promise<NativeOpenFile>;
	atomicReplace<T>(path: string, bytes: Uint8Array, options: NativeAtomicReplaceOptions<T>): Promise<T>;
	mkdirParents(path: string, options?: NativeOperationOptions): Promise<void>;
}

export type NativeFileSystemErrorCode =
	| "not-found"
	| "not-directory"
	| "is-directory"
	| "access-denied"
	| "already-exists"
	| "invalid-path"
	| "changed"
	| "aborted"
	| "io-error";

export class NativeFileSystemError extends Error {
	constructor(
		readonly code: NativeFileSystemErrorCode,
		readonly operation: string,
		readonly path: string,
		options?: ErrorOptions,
	) {
		super(`${operation} failed for ${path}`, options);
		this.name = "NativeFileSystemError";
	}
}
