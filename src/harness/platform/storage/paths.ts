import os from "node:os";
import path from "node:path";

/** 从工作目录到文件系统根，按就近顺序遍历。 */
export function* ancestorDirectories(cwd: string) {
	for (let dir = path.resolve(cwd);;) {
		yield dir;
		const parent = path.dirname(dir);
		if (parent === dir) return;
		dir = parent;
	}
}

/** Win32 的单根路径依赖当前盘符，不能独立标识文件。 */
export function isFullyQualifiedPath(value: string, paths: typeof path.posix): boolean {
	return paths.sep === "\\" ? /^(?:[a-z]:[/\\]|[/\\]{2}[^/\\]+[/\\][^/\\]+)/iu.test(value) : paths.isAbsolute(value);
}

export function within(root: string, file: string): boolean {
	const relative = path.relative(root, file);
	return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const storageDirectory = () => path.join(os.homedir(), ".pi");
const userCacheDirectory = () => path.join(storageDirectory(), "cache");
export const resourceCacheDirectory = () => path.join(userCacheDirectory(), "opi");
export const userHistoryPath = () => path.join(userCacheDirectory(), "user-history", "history.jsonl");
export const subagentRunsDirectory = (agentDir: string) => path.resolve(agentDir, "subagent-runs");
export const telemetryRunsDirectory = () => path.join(storageDirectory(), "telemetry", "runs");
export const telemetryReportDirectory = () => path.join(storageDirectory(), "telemetry", "reports", "latest");
export const shellOutputDirectory = () => path.join(os.tmpdir(), "o-pi", "shell");
export const exportDirectoryPrefix = () => path.join(os.tmpdir(), "opi-export-");
