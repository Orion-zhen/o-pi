import path from "node:path";
import { subagentRunsDirectory } from "../storage/paths.ts";
import { getAgentDir } from "../storage/sdk-paths.ts";

export function subagentSessionFile(workspaceKey: string, runId: string): string {
	if (!/^[\w-]+$/u.test(runId)) throw new Error("Invalid subagent run ID");
	return path.join(subagentRunsDirectory(getAgentDir()), workspaceKey, `${runId}.jsonl`);
}
