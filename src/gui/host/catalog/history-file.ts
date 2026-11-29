import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { getSessionsDir } from "../../../harness/storage/sdk-paths.ts";
import { isSshHistoryDir, sshHistoryRoot } from "../workspace/location.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { readSessionPaths } from "./session-index.ts";

/** 历史修改仅接受共享目录中的普通文件，返回身份信息供并发修改检查。 */
export async function inspectHistoryFile(file: string) {
	const root = await realpath(isSshHistoryDir(path.dirname(file)) ? sshHistoryRoot() : getSessionsDir());
	const parent = await realpath(path.dirname(file));
	const relative = path.relative(root, parent);
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
		throw new Error("会话文件位于共享历史目录之外。");
	const info = await lstat(file, { bigint: true });
	if (!info.isFile()) throw new Error("只允许修改普通会话文件，不允许符号链接。");
	return { parent, dev: info.dev, ino: info.ino, size: info.size, mtime: info.mtimeNs, ctime: info.ctimeNs };
}

export async function renameHistoryFile(file: string, name: string): Promise<void> {
	if (!(await readSessionPaths()).has(file)) throw new Error("历史记录已不存在，请刷新列表。");
	await inspectHistoryFile(file);
	SessionManager.open(file).appendSessionInfo(name);
}
