import type { FsError } from "../../../workspace/filesystem/contracts/result.ts";
import type { BasicFileError, FailedResult } from "./errors.ts";

export type { FailedResult, FileToolError } from "./errors.ts";
export type ToolOutcome<T> = T | FailedResult;
export type BasicFailure = { status: "failed"; error: BasicFileError };

export function fail(code: BasicFileError["code"], message: string, options: Omit<BasicFileError, "code" | "message"> = {}): BasicFailure {
	return { status: "failed", error: { code, message, ...options } };
}

export function operationAborted(): FailedResult {
	return fail("OPERATION_ABORTED", "Operation aborted.");
}

export function fileToolsClosed(): FailedResult {
	return fail("OPERATION_ABORTED", "File-tools host is shut down.");
}

export function isFailed(result: unknown): result is Readonly<FailedResult> {
	return typeof result === "object" && result !== null && "status" in result && result.status === "failed";
}

export interface FsErrorMappingOptions {
	readonly notFound?: "file" | "path";
	readonly path?: string;
	readonly next?: string;
	readonly message?: string;
}

/** 将文件系统错误映射为工具错误。 */
export function mapFsError(error: FsError, options: FsErrorMappingOptions = {}): BasicFailure {
	const code = fileToolCode(error, options.notFound ?? "path");
	const message = options.message ?? error.message;
	return fail(code, message, {
		path: options.path ?? error.path,
		...(options.next !== undefined ? { next: options.next } : {}),
		...(error.details === undefined ? {} : { details: { ...error.details } }),
	});
}

function fileToolCode(error: FsError, notFound: "file" | "path"): BasicFileError["code"] {
	switch (error.code) {
		case "invalid-path": return "INVALID_PATH";
		case "not-found": return notFound === "file" ? "FILE_NOT_FOUND" : "PATH_NOT_FOUND";
		case "not-file": return "NOT_A_FILE";
		case "not-directory": return "NOT_A_DIRECTORY";
		case "blocked": return "PROTECTED_PATH";
		case "access-denied":
		case "write-failed": return "ACCESS_DENIED";
		case "too-large": return "OUTPUT_LIMIT_EXCEEDED";
		case "invalid-utf8": return "ENCODING_UNSUPPORTED";
		case "binary": return "BINARY_FILE_UNSUPPORTED";
		case "aborted": return "OPERATION_ABORTED";
		case "changed-during-read": return "STALE_READ";
	}
}
