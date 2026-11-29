import type path from "node:path";
import { isFullyQualifiedPath } from "../../filesystem/kernel/access-policy.ts";

export function readRemotePathString(value: unknown): string {
	if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid remote path");
	return value;
}

export function readRemoteAbsolutePath(value: unknown, paths: typeof path): string {
	const file = readRemotePathString(value);
	if (!isFullyQualifiedPath(file, paths)) throw new Error("Invalid remote absolute path");
	return file;
}
