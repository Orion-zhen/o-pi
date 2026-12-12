import path from "node:path";
import type { WorkspaceInfo } from "../protocol.ts";
import { isFullyQualifiedPath } from "../../filesystem/kernel/access-policy.ts";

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
	if (!value || typeof value !== "object" || !("platform" in value && "homeDirectory" in value && "root" in value && "temporaryDirectory" in value && "hasPowerShell" in value)) {
		throw new Error("Invalid remote workspace");
	}
	const { platform } = value;
	if (platform !== "linux" && platform !== "darwin" && platform !== "win32") throw new Error("Invalid remote workspace platform");
	const paths = platform === "win32" ? path.win32 : path.posix;
	const root = readRemoteAbsolutePath(value.root, paths);
	if (/[\r\n]/u.test(root)) throw new Error("Invalid remote workspace directory");
	return {
		paths, platform, root, hasPowerShell: value.hasPowerShell === true,
		homeDirectory: readRemoteAbsolutePath(value.homeDirectory, paths),
		temporaryDirectory: readRemotePathString(value.temporaryDirectory),
	} satisfies WorkspaceInfo & { paths: typeof path };
}
