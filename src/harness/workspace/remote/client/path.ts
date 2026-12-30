import path from "node:path";
import type { WorkspaceInfo } from "../protocol.ts";
import { isRecord } from "../../../platform/record.ts";
import { isFullyQualifiedPath } from "../../../platform/storage/paths.ts";

function readRemotePathString(value: unknown): string {
	if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid remote path");
	return value;
}

export function readRemoteAbsolutePath(value: unknown, paths: typeof path): string {
	const file = readRemotePathString(value);
	if (!isFullyQualifiedPath(file, paths)) throw new Error("Invalid remote absolute path");
	return file;
}

export function readWorkspaceInfo(value: unknown) {
	if (!isRecord(value) || typeof value.hasPowerShell !== "boolean") throw new Error("Invalid remote workspace");
	const { platform, hasPowerShell, canonicalTemporaryDirectory } = value;
	if (platform !== "linux" && platform !== "darwin" && platform !== "win32") throw new Error("Invalid remote workspace platform");
	const paths = platform === "win32" ? path.win32 : path.posix;
	const root = readRemoteAbsolutePath(value.root, paths);
	if (/[\r\n]/u.test(root)) throw new Error("Invalid remote workspace directory");
	return {
		paths, platform, root, hasPowerShell,
		homeDirectory: readRemoteAbsolutePath(value.homeDirectory, paths),
		agentDirectory: readRemoteAbsolutePath(value.agentDirectory, paths),
		temporaryDirectory: readRemotePathString(value.temporaryDirectory),
		canonicalTemporaryDirectory: canonicalTemporaryDirectory === undefined ? undefined : readRemoteAbsolutePath(canonicalTemporaryDirectory, paths),
	} satisfies WorkspaceInfo & { paths: typeof path };
}
