import type { WorkspaceSite } from "../workspace/site.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { skillResourceErrorResult } from "./execute.ts";
import type { ExecuteShellRuntime, ShellExecutionResult } from "./types.ts";
import type { SkillSite } from "../skill-context/resources.ts";
import type { Askpass } from "./runtime/askpass.ts";
import { loadShellToolsConfig, type ShellToolsConfig } from "./runtime/config.ts";
import type { ShellSessionMetadata } from "./runtime/environment.ts";
import type { ShellName } from "./runtime/platform.ts";
import { resolveShellSkillPaths } from "./skill-paths.ts";

export interface ShellParams {
	command: string;
	timeout?: number;
	workdir?: string;
}

type RunShell = (runtime: ExecuteShellRuntime) => Promise<ShellExecutionResult>;

interface PreparedShell {
	env: NodeJS.ProcessEnv;
	run: RunShell;
	withAskpass?(command: string, ask: Askpass): RunShell;
}

export interface ShellWorkspace extends Pick<WorkspaceSite, "platform" | "paths" | "cwd"> {
	skills: SkillSite;
	prepare(call: { shell: ShellName; command: string; source: string; cwd: string; timeout: number; config: ShellToolsConfig;
		session: Omit<ShellSessionMetadata, "sessionFile">; hostSessionFile: string | undefined; signal: AbortSignal | undefined }): Promise<PreparedShell>;
}

export function createShellCalls(site: ShellWorkspace) {
	// Pi 在 tool_call 和 execute 中使用同一个参数对象。只执行一次已经审批的快照。
	const saved = new WeakMap<ShellParams, RunShell>();

	function resolveSkills(shell: ShellName, params: ShellParams, ctx: ExtensionContext, signal?: AbortSignal) {
		return resolveShellSkillPaths(shell, params, ctx, site.skills, signal);
	}

	async function prepare(shell: ShellName, params: ShellParams, ctx: ExtensionContext, signal = ctx.signal) {
		const script = await resolveSkills(shell, params, ctx, signal);
		if (script.kind === "error") return script;
		const config = await loadShellToolsConfig();
		const cwd = site.paths.resolve(site.cwd(ctx), script.workdir ?? ".");
		const { sessionManager, model, thinkingLevel } = ctx;
		const session = { sessionId: sessionManager.getSessionId(),
			...(model && { provider: model.provider, model: model.id }), ...(thinkingLevel !== undefined && { reasoningLevel: thinkingLevel }) };
		const bound = await site.prepare({ shell, command: script.command, source: params.command, cwd, config, session, hostSessionFile: sessionManager.getSessionFile(), signal,
			timeout: params.timeout ?? config.default_timeout_seconds });
		return { kind: script.kind, command: script.command, cwd, ...bound };
	}

	return {
		platform: site.platform, prepare, resolveSkills,
		save(input: ShellParams, run: RunShell) { saved.set(input, run); },
		async execute(shell: ShellName, input: ShellParams, ctx: ExtensionContext, runtime: ExecuteShellRuntime) {
			const approved = saved.get(input);
			if (approved) {
				saved.delete(input);
				return approved(runtime);
			}
			const call = await prepare(shell, input, ctx, runtime.signal);
			return call.kind === "error" ? skillResourceErrorResult(shell, call) : call.run(runtime);
		},
	};
}

export type ShellCalls = ReturnType<typeof createShellCalls>;
