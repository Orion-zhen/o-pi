import { stat } from "node:fs/promises";
import { isRemoteLocation } from "../harness/workspace/remote/connections/target.ts";
import type { SessionManager } from "../harness/session/history/manager.ts";
import { createWorkspaceManager } from "../harness/session/history/location.ts";
import { withWorkspaceLocation, type TakeRemoteWorkspace } from "./workspace/open.ts";

/** 先发布会话身份供界面订阅，再等待可能要求信任答复的装配。 */
export async function withInitialSession<T>(
	cwd: string, signal: AbortSignal,
	attach: (manager: SessionManager, takeRemote?: TakeRemoteWorkspace) => Promise<T> | T,
) {
	return withWorkspaceLocation(cwd, process.cwd(), signal, async (workspace, takeRemote) => {
		if (!isRemoteLocation(workspace.cwd) && !(await stat(workspace.sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
		signal.throwIfAborted();
		return attach(createWorkspaceManager(workspace), takeRemote);
	});
}
