import { realpath } from "node:fs/promises";
import { localAgentProject, type AgentProject } from "./agents.ts";
import type { UnpersistedSubagentRunResult } from "./types.ts";
import { resolveAgentCwd } from "./cwd.ts";
import { writeAgentResult } from "./persist.ts";
import { runPiProcess } from "./launch.ts";

export interface AgentWorkspace extends AgentProject {
	root: string;
	resolveCwd(input: string, signal?: AbortSignal): Promise<string>;
	writeAgentResult(result: UnpersistedSubagentRunResult, index: number): Promise<string>;
	runProcess: typeof runPiProcess;
}

export function localAgentWorkspace(ctx: { cwd: string }): AgentWorkspace {
	return {
		...localAgentProject(ctx),
		root: ctx.cwd,
		resolveCwd: async input => resolveAgentCwd(await realpath(ctx.cwd), input),
		writeAgentResult,
		runProcess: runPiProcess,
	};
}
