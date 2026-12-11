import { pathsEqual } from "../../session/paths.ts";
import { safeRealpath } from "../../project-resources/paths.ts";

/** SDK 会话可能保存同一宿主目录的符号链接路径。CLI 与 GUI 也可能通过不同符号链接访问配置目录。 */
export function isRemoteSessionCwd(cwd: string, localState: string): boolean {
	return pathsEqual(cwd, localState) || pathsEqual(safeRealpath(cwd) ?? cwd, safeRealpath(localState) ?? localState);
}
