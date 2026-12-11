import { getAgentDir } from "../../../harness/session/paths.ts";
import type { SessionManager } from "../../../harness/session/manager.ts";
import { parseSessionEntries } from "../../../harness/session/jsonl.ts";
import { serializeSessionBranch } from "../../../harness/session/export.ts";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createWorkspaceManager, isRemoteHistoryDir, storedWorkspace, type WorkspaceLocation } from "../../../harness/runtime/workspace.ts";
import { exportDirectoryPrefix } from "../../../harness/storage/paths.ts";
import { retainStoragePath } from "../../../harness/storage/active.ts";
import { replaceConfigFile } from "../../../harness/config/file.ts";
import type { CompactionSettings } from "@earendil-works/pi-coding-agent";
import { DEFAULT_COMPACTION_SETTINGS, type WorkspaceSettings } from "../../../harness/runtime/settings.ts";
import type { WorkspaceSession } from "../../../harness/runtime/session/workspace-session.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";

export async function exportSession(
	session: Pick<WorkspaceSession, "sessionManager" | "sessionId" | "exportToHtml">,
	format: "jsonl" | "html",
	emit: (event: GuiEvent) => void,
): Promise<void> {
	if (format === "jsonl") {
		emit({ type: "download", name: `${session.sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(session.sessionManager) });
		return;
	}
	const directory = await mkdtemp(exportDirectoryPrefix());
	const release = retainStoragePath(directory);
	try {
		const file = path.join(directory, `session.${format}`);
		await session.exportToHtml(file);
		emit({
			type: "download",
			name: `${session.sessionId}.${format}`,
			content: await readFile(file, "utf8"),
			mimeType: "text/html",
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
	return { cwd: isRemoteHistoryDir(cwd) ? storedWorkspace(cwd) : cwd, sdkCwd };
}

export async function importSession(content: string, current: WorkspaceLocation, signal?: AbortSignal): Promise<SessionManager> {
	const entries = parseSessionEntries(content);
	const header = entries[0];
	if (header?.type !== "session" || typeof header.cwd !== "string") throw new Error("无效会话 JSONL，缺少 session header。");
	const workspace = await importWorkspace(header.cwd, current);
	signal?.throwIfAborted();
	const manager = createWorkspaceManager(workspace);
	manager.copyEntries(header, entries.slice(1));
	return manager;
}

export async function readSettingsFile(): Promise<string> {
	const fullPath = path.join(getAgentDir(), "settings.json");
	try {
		return await readFile(fullPath, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
		throw error;
	}
}

export async function saveSettingsFile(original: string, content: string): Promise<void> {
	const parsed: unknown = JSON.parse(content);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("设置必须是 JSON 对象。");
	await replaceConfigFile(path.join(getAgentDir(), "settings.json"), original, content);
}

export async function saveCompactionTokens(manager: Pick<WorkspaceSettings, "getGlobalSettings" | "reload">, { reserveTokens, keepRecentTokens }: Pick<typeof DEFAULT_COMPACTION_SETTINGS, "reserveTokens" | "keepRecentTokens">): Promise<void> {
	const current = { ...DEFAULT_COMPACTION_SETTINGS, ...manager.getGlobalSettings().compaction };
	if (reserveTokens === current.reserveTokens && keepRecentTokens === current.keepRecentTokens) return;
	const original = await readSettingsFile();
	const config: { compaction?: CompactionSettings } = JSON.parse(original);
	config.compaction = { ...config.compaction, reserveTokens, keepRecentTokens };
	await saveSettingsFile(original, JSON.stringify(config, null, 2) + "\n");
	await manager.reload();
}
