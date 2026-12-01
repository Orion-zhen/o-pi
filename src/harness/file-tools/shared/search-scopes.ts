import assert from "node:assert/strict";
import type { BasicFileError } from "./errors.ts";
import { fail, type BasicFailure, type ToolOutcome } from "./result.ts";

export type SearchPaths = readonly [string, ...string[]];

export function normalizeSearchPaths(input: Iterable<string> = ["."]): ToolOutcome<SearchPaths> {
	const [first, ...rest] = input;
	if (first === undefined) return fail("INVALID_PATH", "path must contain at least one scope.");
	const paths: SearchPaths = [first, ...rest];
	for (const path of paths) {
		if (path.includes("\0")) return fail("INVALID_PATH", "path must not contain NUL bytes.", { path });
	}
	return paths;
}

export function searchScopeFailure(paths: SearchPaths, errors: readonly { path: string; error: BasicFileError }[]): BasicFailure {
	const first = errors[0];
	assert(first, "All scopes failed without a scope error");
	const { error } = first;
	return { status: "failed", error: { ...error, details: { ...error.details, paths, scope_errors: errors } } };
}
