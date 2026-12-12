import type { FileSnapshot } from "./metadata.ts";
import type { DirectoryRef, FileRef } from "./path.ts";
import type { FsError, FsResult } from "./result.ts";

export type DiscoveryRoot = FileRef | DirectoryRef;
export type DiscoveryRef = FileRef | DirectoryRef;

export interface DiscoveryEntryEvent extends PathDiscoveryEntryEvent {
	readonly snapshot: FileSnapshot;
}

export interface PathDiscoveryEntryEvent {
	readonly type: "entry";
	readonly ref: DiscoveryRef;
	/** 相对原始 discovery root、以 `/` 规范化的路径。 */
	readonly relativePath: string;
}

export interface DiscoverySkipEvent {
	readonly type: "skip";
	readonly path: string;
	readonly reason: "blocked" | "ignored" | "symlink" | "entry-limit" | "depth-limit";
}

export interface DiscoveryErrorEvent {
	readonly type: "error";
	readonly path: string;
	readonly error: FsError;
}

export type DiscoveryEvent = DiscoveryEntryEvent | DiscoverySkipEvent | DiscoveryErrorEvent;
export type PathDiscoveryEvent = PathDiscoveryEntryEvent | DiscoverySkipEvent | DiscoveryErrorEvent;

export interface DiscoveryOptions {
	/** 相对 root 的安全 selector；不含 `/` 的 pattern 递归匹配 basename。 */
	readonly glob?: string;
	readonly maxDepth?: number;
	/** 同一次搜索的所有范围共享此预算，仅遍历器扣减。 */
	readonly entryBudget: { remaining: number };
}

export type Discovery = AsyncIterable<DiscoveryEvent>;
export type PathDiscovery = AsyncIterable<PathDiscoveryEvent>;

export interface DiscoveryOperations {
	discover(root: DiscoveryRoot, options: DiscoveryOptions): Promise<FsResult<Discovery>>;
	discoverPaths(root: DirectoryRef, options: DiscoveryOptions): Promise<FsResult<PathDiscovery>>;
}
