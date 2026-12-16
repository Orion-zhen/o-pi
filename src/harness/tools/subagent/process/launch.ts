import { runAgentProcess, type ProcessRunOptions } from "./run.ts";
import type { ProcessRunInput } from "../types.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";

export function launchSubagent(input: ProcessRunInput, options: ProcessRunOptions, trusted: boolean | undefined,
	remote?: { workspace: RemoteWorkspace; hostCwd: string }) {
	const { cwd, timeoutMs, ...task } = input;
	return runAgentProcess(timeoutMs, remote?.hostCwd ?? cwd, {
		...task, ...(trusted !== undefined && { trusted }),
		...(remote && { remote: { ...remote.workspace.target, path: cwd } }),
	}, options, remote?.workspace.agentEnvironment);
}
