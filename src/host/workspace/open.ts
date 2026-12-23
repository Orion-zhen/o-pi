import { stat } from "node:fs/promises";
import path from "node:path";
import { connectWorkspace } from "../../harness/runtime/workspace-bindings/connect.ts";
import { getAgentDir } from "../../harness/platform/storage/agent-paths.ts";
import { isRemoteHistoryDir, type WorkspaceLocation } from "../../harness/session/history/location.ts";
import { prepareRemoteSessionDir } from "../../harness/workspace/remote/session-state/directory.ts";
import { formatRemoteLocation, remoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import type { RemoteWorkspace } from "../../harness/workspace/remote/workspace.ts";

export type TakeRemoteWorkspace = () => RemoteWorkspace | undefined;

export async function requireLocalDirectory(cwd: string) {
	if (!(await stat(cwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
}

export async function withWorkspaceLocation<T>(input: string, base: string, signal: AbortSignal, purpose: "create" | "browse",
	use: (location: WorkspaceLocation, takeRemote?: TakeRemoteWorkspace) => Promise<T>) {
	signal.throwIfAborted();
	const target = remoteLocation(input);
	if (!target) {
		if (remoteLocation(base) && !path.isAbsolute(input)) throw new Error("请选择宿主机上的绝对路径。");
		const cwd = path.resolve(base, input);
		if (isRemoteHistoryDir(cwd)) throw new Error("请通过远程工作区入口打开项目。");
		if (purpose === "create") {
			await requireLocalDirectory(cwd);
			signal.throwIfAborted();
		}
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
