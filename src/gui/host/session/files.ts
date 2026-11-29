import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { completeSshPaths } from "../../../harness/ssh/path-completion.ts";
import { canReferenceFile } from "../../shared/file-reference.ts";
import type { Worktree } from "../workspace/workspace-path.ts";
import { createWorkspaceManager, isSshHistoryDir, storedWorkspace, type WorkspaceLocation } from "../workspace/location.ts";
import { exportDirectoryPrefix } from "../../../harness/storage/paths.ts";
import { retainStoragePath } from "../../../harness/storage/active.ts";
import { replaceConfigFile } from "../../../harness/config-file.ts";
import {
	getAgentDir,
	parseSessionEntries,
	type AgentSession,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { GuiEvent } from "../../shared/protocol/events.ts";

export async function completeFiles(cwd: Worktree, prefix: string): Promise<string[]> {
	if ("host" in cwd) return (await completeSshPaths(cwd, prefix, canReferenceFile)).map(item => item.value);
	const directory = prefix.endsWith("/") ? prefix : path.dirname(prefix);
	const base = prefix.endsWith("/") ? "" : path.basename(prefix);
	const entries = await cwd.native.readdir(path.resolve(cwd.root, directory));
	const parent = directory === "." ? "" : directory.endsWith("/") ? directory : `${directory}/`;
	const files: string[] = [];
	for (const entry of entries) {
		if (!entry.name.startsWith(base)) continue;
		const candidate = parent + entry.name + (entry.kind === "directory" ? "/" : "");
		if (canReferenceFile(candidate)) files.push(candidate);
		if (files.length === 100) break;
	}
	return files;
}

export async function exportSession(
	session: AgentSession,
	format: "jsonl" | "html",
	emit: (event: GuiEvent) => void,
): Promise<void> {
	const directory = await mkdtemp(exportDirectoryPrefix());
	const release = retainStoragePath(directory);
	try {
		const file = path.join(directory, `session.${format}`);
		if (format === "jsonl") session.exportToJsonl(file);
		else await session.exportToHtml(file);
		emit({
			type: "download",
			name: `${session.sessionId}.${format}`,
			content: await readFile(file, "utf8"),
			mimeType: format === "html" ? "text/html" : "application/x-ndjson",
		});
	} finally {
		try { await rm(directory, { recursive: true, force: true }); }
		finally { release(); }
	}
}

async function importWorkspace(sdkCwd: string, current: WorkspaceLocation): Promise<WorkspaceLocation> {
	try {
		if (!(await stat(sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return current;
		throw error;
	}
	const cwd = path.resolve(sdkCwd);
	return { cwd: isSshHistoryDir(cwd) ? storedWorkspace(cwd) : cwd, sdkCwd };
}

export async function importSession(content: string, current: WorkspaceLocation): Promise<SessionManager> {
	const entries = parseSessionEntries(content);
	const header = entries.find((entry) => entry.type === "session");
	if (!header) throw new Error("无效会话 JSONL，缺少 session header。");
	const workspace = await importWorkspace(header.cwd, current);
	const manager = createWorkspaceManager(workspace);
	const file = manager.getSessionFile();
	if (!file) throw new Error("未能创建导入会话。");
	await mkdir(path.dirname(file), { recursive: true });
	// 导入是独立会话，不能与仍在运行的源会话共用标识。
	const imported = entries.map((entry) => entry.type === "session" ? { ...entry, id: manager.getSessionId(), cwd: workspace.sdkCwd } : entry);
	await writeFile(file, imported.map((entry) => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600, flag: "wx" });
	return SessionManager.open(file);
}

export async function readConfig(file: "settings.json"): Promise<string> {
	const fullPath = path.join(getAgentDir(), file);
	try {
		return await readFile(fullPath, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
		throw error;
	}
}

export async function saveConfig(file: "settings.json", original: string, content: string): Promise<void> {
	const parsed: unknown = JSON.parse(content);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("设置必须是 JSON 对象。");
	await replaceConfigFile(path.join(getAgentDir(), file), original, content);
}
