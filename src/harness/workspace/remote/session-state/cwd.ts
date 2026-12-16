import { pathsEqual } from "../../../platform/storage/agent-paths.ts";
import { safeRealpath } from "../../resources/paths.ts";

/** SDK 会话可能保存同一宿主目录的符号链接路径。不同客户端 也可能通过不同符号链接访问配置目录。 */
export function isRemoteSessionCwd(cwd: string, localState: string): boolean {
	return pathsEqual(cwd, localState) || pathsEqual(safeRealpath(cwd) ?? cwd, safeRealpath(localState) ?? localState);
}
