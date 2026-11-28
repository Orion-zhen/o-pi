import { canonicalizePath, pathsEqual } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js";

/** SDK 会话可能保存同一宿主目录的符号链接路径。localState 已由启动入口规范化。 */
export function isSshSessionCwd(cwd: string, localState: string): boolean {
	return pathsEqual(cwd, localState) || pathsEqual(canonicalizePath(cwd), localState);
}
