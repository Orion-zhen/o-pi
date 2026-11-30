import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { canonicalizePath, pathsEqual } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js";

/** SDK 会话可能保存同一宿主目录的符号链接路径。CLI 与 GUI 也可能通过不同符号链接访问配置目录。 */
export function isSshSessionCwd(cwd: string, localState: string): boolean {
	return pathsEqual(cwd, localState) || pathsEqual(canonicalizePath(cwd), canonicalizePath(localState));
}

export function isTrustedSshProject(localState: string, ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): boolean {
	return isSshSessionCwd(ctx.cwd, localState) && ctx.isProjectTrusted();
}
