import type { FsError } from "../../../../workspace/filesystem/contracts/result.ts";
import type { GrepSkippedFiles } from "../types.ts";

export type GrepSkipCounts = Required<GrepSkippedFiles>;

export function createGrepSkippedFiles(): GrepSkipCounts {
	return { binary: 0, invalid_utf8: 0, access_denied: 0, too_large: 0, changed: 0 };
}

/** 记录已知的可跳过文件读取错误，并返回是否完成记录。 */
export function recordSkippedFile(stats: GrepSkipCounts, error: FsError): boolean {
	switch (error.code) {
		case "binary": stats.binary += 1; return true;
		case "invalid-utf8": stats.invalid_utf8 += 1; return true;
		case "access-denied": stats.access_denied += 1; return true;
		case "too-large": stats.too_large += 1; return true;
		case "changed-during-read":
		case "not-found":
		case "not-file": stats.changed += 1; return true;
		default: return false;
	}
}

export function skippedCount(skipped: GrepSkippedFiles | undefined) {
	return skipped && Object.values(skipped).reduce((sum, count) => sum + (count ?? 0), 0);
}

export function compactGrepSkippedFiles(counts: GrepSkipCounts): GrepSkippedFiles {
	return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}
