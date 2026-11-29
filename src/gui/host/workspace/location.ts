import path from "node:path";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { prepareSshSessionDir, readSshSessionTarget, sshSessionRoot } from "../../../harness/ssh/session-dir.ts";
import { isSshSessionCwd } from "../../../harness/ssh/session-cwd.ts";
import { formatSshLocation } from "../../../harness/ssh/target.ts";
import { openSshWorkspace, type SshWorkspace } from "../../../harness/ssh/workspace.ts";
import { isSshLocation, sshLocation } from "../../shared/workspace-location.ts";

export const sshHistoryRoot = () => sshSessionRoot(getAgentDir());
export const isSshHistoryDir = (dir: string) => isSshSessionCwd(path.dirname(path.dirname(dir)), sshHistoryRoot());

export function storedWorkspace(dir: string): string {
	const { host, root } = readSshSessionTarget(getAgentDir(), dir);
	return formatSshLocation(host, root);
}

export function historyWorkspace(dir: string, cwd: string, remote: string | undefined): string | undefined {
	if (remote !== undefined) return isSshSessionCwd(cwd, dir) ? remote : undefined;
	return isSshLocation(cwd) || isSshHistoryDir(cwd) ? undefined : cwd;
}

export function managerWorkspace(manager: SessionManager): string {
	const cwd = manager.getCwd();
	const dir = manager.getSessionDir();
	const remote = isSshHistoryDir(dir) ? storedWorkspace(dir) : undefined;
	const location = historyWorkspace(dir, manager.getHeader()?.cwd ?? cwd, remote);
	if (location === undefined) throw new Error("会话与历史目录中的工作区不匹配。");
	return remote ?? cwd;
}

export interface WorkspaceLocation { cwd: string; sdkCwd: string }
export type TakeSshWorkspace = () => SshWorkspace | undefined;

export function createWorkspaceManager({ cwd, sdkCwd }: WorkspaceLocation) {
	return SessionManager.create(sdkCwd, isSshLocation(cwd) ? sdkCwd : undefined);
}

export class SshConnectionError extends Error {}

export async function connectWorkspace(target: Parameters<typeof openSshWorkspace>[0], signal: AbortSignal) {
	try { return await openSshWorkspace(target, signal); }
	catch (error) {
		signal.throwIfAborted();
		throw new SshConnectionError(error instanceof Error ? error.message : String(error), { cause: error });
	}
}

export async function withWorkspaceLocation<T>(input: string, base: string, signal: AbortSignal,
	use: (location: WorkspaceLocation, takeRemote?: TakeSshWorkspace) => Promise<T>) {
	const target = sshLocation(input);
	if (!target) {
		if (sshLocation(base) && !path.isAbsolute(input)) throw new Error("请选择宿主机上的绝对路径。");
		const cwd = path.resolve(base, input);
		if (isSshHistoryDir(cwd)) throw new Error("请通过 SSH 工作区入口打开项目。");
		return use({ cwd, sdkCwd: cwd });
	}
	let unclaimed: SshWorkspace | undefined = await connectWorkspace(target, signal);
	const { host, root } = unclaimed;
	const takeRemote = () => {
		const workspace = unclaimed;
		unclaimed = undefined;
		return workspace;
	};
	try {
		const sdkCwd = await prepareSshSessionDir(getAgentDir(), host, root);
		signal.throwIfAborted();
		return await use({ cwd: formatSshLocation(host, root), sdkCwd }, takeRemote);
	} finally { await takeRemote()?.dispose(); }
}
