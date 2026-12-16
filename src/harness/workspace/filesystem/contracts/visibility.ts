import type { DirectoryRef, ExistingPathKind, ExistingRef } from "./path.ts";
import type { FsResult } from "./result.ts";

export type BuiltinIgnoreProfile = "none" | "minimal" | "performance";

export interface IgnoreConfig {
	piignore: {
		enabled: boolean;
	};
	gitignore: {
		enabled: boolean;
		trackedFilesBypass: boolean;
	};
	builtinProfile: BuiltinIgnoreProfile;
}

/** Immutable visibility policy produced by the config loader for one invocation cwd. */
export interface VisibilityPolicy {
	readonly ignoredPaths: readonly string[];
	readonly ignore: IgnoreConfig;
}

export type VisibilityAnnotation =
	| { readonly ignored: false }
	| { readonly ignored: true; readonly source: string; readonly prune: boolean };

export interface VisibilityDirectoryEntry {
	readonly name: string;
	readonly kind: ExistingPathKind;
}

export interface VisibilityOperations {
	evaluate(ref: ExistingRef): Promise<FsResult<VisibilityAnnotation>>;
	/** 复用调用方已有的目录快照，加载只影响该目录后代的 ignore 规则。 */
	prepareDirectory(
		directory: DirectoryRef,
		entries: readonly VisibilityDirectoryEntry[],
	): Promise<FsResult<void>>;
}
