import path from "node:path";
import { getAgentDir, getSessionsDir } from "../../platform/storage/agent-paths.ts";
import { SessionManager } from "../../session/history/manager.ts";
import { prepareRemoteSessionDir, readRemoteSessionTarget, remoteSessionRoot, sessionProtocol } from "../../workspace/remote/session-state/directory.ts";
import { isRemoteSessionCwd } from "../../workspace/remote/session-state/cwd.ts";
import { availableRemoteProtocols } from "../../workspace/remote/connections/registry.ts";
import { formatRemoteLocation, isRemoteLocation, remoteLocation } from "../../workspace/remote/connections/target.ts";
import type { openRemoteWorkspace, RemoteWorkspace } from "../../workspace/remote/workspace.ts";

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
	const location = historyWorkspace(dir, manager.getHeader()?.cwd ?? cwd, remote);
	if (location === undefined) throw new Error("会话与历史目录中的工作区不匹配。");
	return remote ?? cwd;
}

export interface WorkspaceLocation { cwd: string; sdkCwd: string }
export type TakeRemoteWorkspace = () => RemoteWorkspace | undefined;

export function openHistoryManager(file: string) {
	const dir = path.dirname(path.resolve(file));
	return SessionManager.open(file, isRemoteHistoryDir(dir) ? dir : undefined);
}

export function createWorkspaceManager({ cwd, sdkCwd }: WorkspaceLocation) {
	return SessionManager.create(sdkCwd, isRemoteLocation(cwd) ? sdkCwd : undefined);
}

export class RemoteConnectionError extends Error {}

export async function connectWorkspace(target: Parameters<typeof openRemoteWorkspace>[0], signal: AbortSignal) {
	try {
		const { openRemoteWorkspace } = await import("../../workspace/remote/workspace.ts");
		return await openRemoteWorkspace(target, signal);
	}
	catch (error) {
		signal.throwIfAborted();
		throw new RemoteConnectionError(error instanceof Error ? error.message : String(error), { cause: error });
	}
}

export async function withWorkspaceLocation<T>(input: string, base: string, signal: AbortSignal,
	use: (location: WorkspaceLocation, takeRemote?: TakeRemoteWorkspace) => Promise<T>) {
	signal.throwIfAborted();
	const target = remoteLocation(input);
	if (!target) {
		if (remoteLocation(base) && !path.isAbsolute(input)) throw new Error("请选择宿主机上的绝对路径。");
		const cwd = path.resolve(base, input);
		if (isRemoteHistoryDir(cwd)) throw new Error("请通过远程工作区入口打开项目。");
		return use({ cwd, sdkCwd: cwd });
	}
	let unclaimed: RemoteWorkspace | undefined = await connectWorkspace(target, signal);
	const resolved = unclaimed.target;
	const takeRemote = () => {
		const workspace = unclaimed;
		unclaimed = undefined;
		return workspace;
	};
	try {
		const sdkCwd = await prepareRemoteSessionDir(getAgentDir(), resolved);
		signal.throwIfAborted();
		return await use({ cwd: formatRemoteLocation(resolved), sdkCwd }, takeRemote);
	} finally { await takeRemote()?.dispose(); }
}
