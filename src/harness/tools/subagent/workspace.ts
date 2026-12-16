import type { ProcessRunOptions } from "./process/run.ts";
import { localSessionStorageKey } from "../../platform/storage/agent-paths.ts";
import { realpath } from "node:fs/promises";
import type { ProcessRunInput, ProcessRunResult } from "./types.ts";
import { resolveAgentCwd } from "./cwd.ts";
import { launchSubagent } from "./process/launch.ts";

export interface AgentWorkspaceContext { cwd: string; isProjectTrusted(): boolean }

export interface AgentWorkspace {
	/** 父工作区的相对存储路径，与子任务的执行目录无关。 */
	sessionStorageKey(): string;
	resolveCwd(input: string, signal: AbortSignal): Promise<string>;
	runProcess(input: ProcessRunInput, options: ProcessRunOptions): Promise<ProcessRunResult>;
}

export function localAgentWorkspace(ctx: AgentWorkspaceContext): AgentWorkspace {
	const cwd = ctx.cwd;
	return {
		sessionStorageKey: () => localSessionStorageKey(cwd),
		resolveCwd: async input => resolveAgentCwd(await realpath(cwd), input),
		async runProcess(input, options) {
			if (input.profile) return launchSubagent(input, options, undefined);
			const trusted = ctx.isProjectTrusted();
			// 子目录可能包含独立的 .pi 资源，不把父目录的授权扩大到子目录。
			const reuseTrust = !trusted || input.cwd === await realpath(cwd);
			return launchSubagent(input, options, reuseTrust ? trusted : undefined);
		},
	};
}
