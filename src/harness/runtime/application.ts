import { stat } from "node:fs/promises";
import { isRemoteLocation } from "../workspace/remote/connections/target.ts";
import type { SessionManager } from "../session/history/manager.ts";
import { createWorkspaceManager, openHistoryManager, withWorkspaceLocation, type TakeRemoteWorkspace } from "./workspace-bindings/location.ts";

/** 先发布会话身份供界面订阅，再等待可能要求信任答复的装配。 */
export async function startApplication<T>(
	input: { cwd: string } | { sessionFile: string }, signal: AbortSignal,
	attach: (manager: SessionManager, takeRemote?: TakeRemoteWorkspace) => Promise<T> | T,
) {
	signal.throwIfAborted();
	if ("sessionFile" in input) {
		if (!(await stat(input.sessionFile)).isFile()) throw new Error("会话路径不是文件。");
		signal.throwIfAborted();
		return attach(openHistoryManager(input.sessionFile));
	}
	return withWorkspaceLocation(input.cwd, process.cwd(), signal, async (workspace, takeRemote) => {
		if (!isRemoteLocation(workspace.cwd) && !(await stat(workspace.sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
		signal.throwIfAborted();
		return attach(createWorkspaceManager(workspace), takeRemote);
	});
}
