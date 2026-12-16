import { stat } from "node:fs/promises";
import path from "node:path";
import { contentText } from "@earendil-works/pi-ai";
import { CODEX_SPEED_ENTRY, getCodexSpeed } from "../../harness/models/codex-speed/state.ts";
import { SessionManager } from "../../harness/session/history/manager.ts";
import { parseSessionEntries } from "../../harness/session/history/jsonl.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { isRemoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import { createWorkspaceManager, isRemoteHistoryDir, openHistoryManager, storedWorkspace, type WorkspaceLocation } from "../../harness/session/history/location.ts";
import { withWorkspaceLocation } from "../workspace/open.ts";

interface SessionLocation extends WorkspaceLocation { file: string }

/** 同一工作区新建会话只继承模型、思考等级和速度。 */
export function newSessionFrom(source: SessionLocation, session: WorkspaceSession) {
	const manager = createWorkspaceManager(source);
	const { model, thinkingLevel, sessionManager } = session;
	if (model) manager.appendModelChange(model.provider, model.id);
	manager.appendThinkingLevelChange(thinkingLevel);
	const speed = getCodexSpeed(model?.provider, sessionManager.getBranch());
	if (speed !== null && speed !== "normal") manager.appendCustomEntry(CODEX_SPEED_ENTRY, speed);
	return { manager, event: { type: "session_start", reason: "new", previousSessionFile: source.file } as const };
}

/** 从用户消息之前分支，返回原文供编辑。 */
export function forkSession(source: SessionLocation, session: WorkspaceSession, entryId: string) {
	const entry = session.sessionManager.getEntry(entryId);
	if (entry?.type !== "message" || entry.message.role !== "user") throw new Error("分支起点不是有效消息。");
	const selectedText = contentText(entry.message.content, "");
	let manager: SessionManager;
	if (entry.parentId) {
		manager = openHistoryManager(source.file);
		manager.createBranchedSession(entry.parentId);
	} else {
		manager = createWorkspaceManager(source);
		manager.newSession({ parentSession: source.file });
	}
	return { manager, selectedText, event: { type: "session_start", reason: "fork", previousSessionFile: source.file } as const };
}

export function prepareRestore(source: SessionLocation, target: string, signal: AbortSignal) {
	return withWorkspaceLocation(target, source.cwd, signal, async ({ cwd, sdkCwd }) => {
		if (!(await stat(sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
		signal.throwIfAborted();
		return { cwd, write: () => SessionManager.forkFrom(source.file, sdkCwd, isRemoteLocation(cwd) ? sdkCwd : undefined) };
	});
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

export async function prepareImport(content: string, current: WorkspaceLocation) {
	const entries = parseSessionEntries(content);
	const header = entries[0];
	if (header?.type !== "session" || typeof header.cwd !== "string") throw new Error("无效会话 JSONL，缺少 session header。");
	const workspace = await importWorkspace(header.cwd, current);
	return {
		cwd: workspace.cwd,
		write() {
			const manager = createWorkspaceManager(workspace);
			manager.copyEntries(header, entries.slice(1));
			return manager;
		},
	};
}
