import { stat } from "node:fs/promises";
import path from "node:path";
import { contentText } from "@earendil-works/pi-ai";
import { CODEX_SPEED_ENTRY, getCodexSpeed } from "../models/codex-speed/state.ts";
import { SessionManager } from "../session/history/manager.ts";
import { parseSessionEntries } from "../session/history/jsonl.ts";
import type { WorkspaceSession } from "../session/workspace-session.ts";
import { isRemoteLocation } from "../workspace/remote/connections/target.ts";
import { createWorkspaceManager, isRemoteHistoryDir, openHistoryManager, storedWorkspace, withWorkspaceLocation, type WorkspaceLocation } from "./workspace-bindings/location.ts";

interface SessionLocation extends WorkspaceLocation { file: string }

/** 同一工作区新建会话只继承模型、思考等级和速度。 */
export function newSessionFrom(source: SessionLocation, session: WorkspaceSession, parentSession?: string) {
	const manager = createWorkspaceManager(source);
	if (parentSession) manager.newSession({ parentSession });
	const { model, thinkingLevel, sessionManager } = session;
	if (model) manager.appendModelChange(model.provider, model.id);
	manager.appendThinkingLevelChange(thinkingLevel);
	const speed = getCodexSpeed(model?.provider, sessionManager.getBranch());
	if (speed !== null && speed !== "normal") manager.appendCustomEntry(CODEX_SPEED_ENTRY, speed);
	return { manager, event: { type: "session_start", reason: "new", previousSessionFile: source.file } as const };
}

/** 默认从用户消息之前分支，返回原文供编辑。显式指定 at 时保留所选条目。 */
export function forkSession(source: SessionLocation, session: WorkspaceSession, entryId: string, position: "before" | "at" = "before") {
	const entry = session.sessionManager.getEntry(entryId);
	if (!entry) throw new Error("分支起点不是有效消息。");
	let selectedText: string | undefined;
	if (position === "before") {
		if (entry.type !== "message" || entry.message.role !== "user") throw new Error("分支起点不是有效消息。");
		selectedText = contentText(entry.message.content, "");
	}
	const target = position === "at" ? entry.id : entry.parentId;
	let manager: SessionManager;
	if (target) {
		manager = openHistoryManager(source.file);
		manager.createBranchedSession(target);
	} else {
		manager = createWorkspaceManager(source);
		manager.newSession({ parentSession: source.file });
	}
	return { manager, selectedText, event: { type: "session_start", reason: "fork", previousSessionFile: source.file } as const };
}

export function restoreSession(source: SessionLocation, target: string, signal: AbortSignal) {
	return withWorkspaceLocation(target, source.cwd, signal, async ({ cwd, sdkCwd }) => {
		if (!(await stat(sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
		signal.throwIfAborted();
		return SessionManager.forkFrom(source.file, sdkCwd, isRemoteLocation(cwd) ? sdkCwd : undefined);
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
