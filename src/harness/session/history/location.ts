import path from "node:path";
import { getAgentDir, getSessionsDir } from "../../platform/storage/agent-paths.ts";
import { SessionManager } from "./manager.ts";
import type { SessionData } from "./jsonl.ts";
import { readRemoteSessionTarget, remoteSessionRoot, sessionProtocol } from "../../workspace/remote/session-state/directory.ts";
import { isRemoteSessionCwd } from "../../workspace/remote/session-state/cwd.ts";
import { availableRemoteProtocols } from "../../workspace/remote/connections/registry.ts";
import { formatRemoteLocation, isRemoteLocation } from "../../workspace/remote/connections/target.ts";

export const remoteHistoryRoots = () => availableRemoteProtocols(process.platform).map(protocol => remoteSessionRoot(getAgentDir(), protocol.name));
export const isRemoteHistoryDir = (dir: string) => sessionProtocol(getAgentDir(), dir) !== undefined;
export function historyRoot(dir: string) {
	const agentDir = getAgentDir();
	const protocol = sessionProtocol(agentDir, dir);
	return protocol ? remoteSessionRoot(agentDir, protocol.name) : getSessionsDir();
}

export function storedWorkspace(dir: string): string {
	return formatRemoteLocation(readRemoteSessionTarget(getAgentDir(), dir));
}

export function historyWorkspace(dir: string, cwd: string, remote: string | undefined): string | undefined {
	if (remote !== undefined) return isRemoteSessionCwd(cwd, dir) ? remote : undefined;
	return isRemoteLocation(cwd) || isRemoteHistoryDir(cwd) ? undefined : cwd;
}

export function managerWorkspace(manager: SessionManager): string {
	const cwd = manager.getCwd();
	const dir = manager.getSessionDir();
	const remote = isRemoteHistoryDir(dir) ? storedWorkspace(dir) : undefined;
	const location = historyWorkspace(dir, manager.getHeader().cwd ?? cwd, remote);
	if (location === undefined) throw new Error("会话与历史目录中的工作区不匹配。");
	return remote ?? cwd;
}

export interface WorkspaceLocation { cwd: string; sdkCwd: string }

export function openHistoryManager(file: string) {
	const dir = path.dirname(path.resolve(file));
	return SessionManager.open(file, isRemoteHistoryDir(dir) ? dir : undefined);
}

export function createWorkspaceManager({ cwd, sdkCwd }: WorkspaceLocation, source?: SessionData) {
	const dir = isRemoteLocation(cwd) ? sdkCwd : undefined;
	return source ? SessionManager.fromEntries(sdkCwd, source, dir) : SessionManager.create(sdkCwd, dir);
}
