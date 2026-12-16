import path from "node:path";
import os from "node:os";
import { lstat, readdir } from "node:fs/promises";
import { getAgentDir, getSessionsDir, getDebugLogPath } from "../../harness/platform/storage/agent-paths.ts";
import { shellOutputDirectory, exportDirectoryPrefix, resourceCacheDirectory, subagentRunsDirectory, telemetryReportDirectory, telemetryRunsDirectory, userHistoryPath } from "../../harness/platform/storage/paths.ts";
import { missingStorage, storageChildren } from "../../harness/platform/storage/tree.ts";
import type { StorageSourceId } from "../../protocol/storage.ts";
import { historyRoot, remoteHistoryRoots } from "../../harness/session/history/location.ts";
import { readSessionIndex } from "../../harness/session/history/catalog.ts";

interface StorageCandidate { root: string; file: string; name: string }
interface StorageSource {
	id: StorageSourceId;
	title: string;
	paths: string[];
	candidates(signal: AbortSignal): Promise<StorageCandidate[]>;
}
const candidate = (root: string, file: string, name = path.basename(file)): StorageCandidate => ({ root, file, name });
const children = async (root: string, accept: (name: string) => boolean) => (await storageChildren(root, accept)).map((file) => candidate(root, file));

export function storageSources(): StorageSource[] {
	const history = userHistoryPath();
	const runs = telemetryRunsDirectory();
	const report = telemetryReportDirectory();
	const resources = resourceCacheDirectory();
	const shell = shellOutputDirectory();
	const temporary = os.tmpdir();
	const exportPrefix = path.basename(exportDirectoryPrefix());
	const agent = getAgentDir();
	const subagents = subagentRunsDirectory(agent);
	return [
		{
			id: "sessions", title: "会话历史",
			paths: [getSessionsDir(), ...remoteHistoryRoots()], async candidates(signal) {
				const entries = await readSessionIndex(undefined, signal);
				return entries.flatMap(({ path: file, summary }) => summary ? [candidate(historyRoot(path.dirname(file)), file, summary.title)] : []);
			},
		},
		{
			id: "subagent-runs", title: "子代理运行会话", paths: [subagents],
			async candidates() {
				try {
					const entries = await readdir(subagents, { recursive: true, withFileTypes: true });
					return entries.filter(entry => entry.isFile() && entry.name.endsWith(".jsonl"))
						.map(entry => candidate(subagents, path.join(entry.parentPath, entry.name)));
				} catch (error) { if (missingStorage(error)) return []; throw error; }
			},
		},
		{
			id: "input", title: "输入历史",
			paths: [history], candidates: async () => [candidate(path.dirname(history), history, "历史输入")],
		},
		{
			id: "telemetry", title: "本地遥测",
			paths: [runs], candidates: () => children(runs, (name) => name.endsWith(".jsonl")),
		},
		{
			id: "reports", title: "离线报告",
			paths: [report], candidates: async () => [candidate(path.dirname(report), report, "最近一次离线报告")],
		},
		{
			id: "resources", title: "程序资源缓存",
			paths: [resources], candidates: () => children(resources, (name) => /^[a-f\d]{64}$/u.test(name)),
		},
		{
			id: "temporary", title: "工具输出与临时文件",
			paths: [shell, temporary],
			async candidates(signal) {
				const result: StorageCandidate[] = [];
				for (const directory of await storageChildren(shell, () => true)) {
					signal.throwIfAborted();
					try { if (!(await lstat(directory)).isDirectory()) continue; }
					catch (error) { if (missingStorage(error)) continue; throw error; }
					for (const file of await storageChildren(directory, (name) => name.endsWith(".log"))) result.push(candidate(shell, file));
				}
				// SDK 暂未提供输出文件的枚举接口，只识别其生成的随机文件名。
				result.push(...await children(temporary, (name) => name.startsWith(exportPrefix) || /^pi-(?:bash-[a-f\d]{16}\.log|codemode-[a-f\d]{16}\.txt|mcp-[a-f\d]{16}(?:\.[\w-]+)?|clipboard-[a-f\d-]{36}\.[\w]+)$/u.test(name)));
				return result;
			},
		},
		{
			id: "logs", title: "SDK 日志",
			paths: [agent], candidates: async () => ["mcp.log", "mcp.log.1", "crashes.json"].map((name) => candidate(agent, path.join(agent, name)))
				.concat(candidate(path.dirname(getDebugLogPath()), getDebugLogPath())),
		},
	];
}
