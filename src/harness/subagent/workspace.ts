import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ProcessRunOptions } from "./process.ts";
import { localSessionStorageKey } from "../storage/sdk-paths.ts";
import { realpath } from "node:fs/promises";
import type { ProcessRunInput, ProcessRunOutput } from "./types.ts";
import { resolveAgentCwd } from "./cwd.ts";
import { runPiProcess } from "./launch.ts";

export interface AgentWorkspace {
	/** 父工作区的相对存储路径，与子任务的执行目录无关。 */
	sessionStorageKey(): string;
	resolveCwd(input: string, signal: AbortSignal): Promise<string>;
	runProcess(input: ProcessRunInput, options: ProcessRunOptions): Promise<ProcessRunOutput>;
}

export function localAgentWorkspace(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): AgentWorkspace {
	const cwd = ctx.cwd;
	return {
		sessionStorageKey: () => localSessionStorageKey(cwd),
		resolveCwd: async input => resolveAgentCwd(await realpath(cwd), input),
		async runProcess(input, options) {
			if (input.agent) return runPiProcess(input, options);
			const trusted = ctx.isProjectTrusted();
			// 子目录可能包含独立的 .pi 资源，不把父目录的授权扩大到子目录。
			const reuseTrust = !trusted || input.cwd === await realpath(cwd);
			return runPiProcess(input, options, reuseTrust ? trusted : undefined);
		},
	};
}
