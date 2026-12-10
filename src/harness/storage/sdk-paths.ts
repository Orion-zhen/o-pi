import path from "node:path";
import { getDefaultSessionDir } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";

export function localSessionStorageKey(cwd: string): string {
	return path.basename(getDefaultSessionDir(cwd));
}

// SDK 尚未公开导出会话目录和调试日志路径。
export { getAgentDir, getSessionsDir, getDebugLogPath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
