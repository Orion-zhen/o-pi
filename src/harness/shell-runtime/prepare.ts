import path from "node:path";
import { createLocalBashOperations, createLocalPowerShellOperations, getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runLocalShell, skillResourceErrorResult } from "../shell-tools/execute.ts";
import type { ExecuteShellRuntime, ShellExecutionResult } from "../shell-tools/types.ts";
import type { RemoteSkillSite, SkillResourceError } from "../skill-context/resources.ts";
import type { SshWorkspace } from "../ssh/workspace.ts";
import type { Askpass } from "./askpass.ts";
import { loadShellToolsConfig } from "./config.ts";
import { buildExecutionEnvironment, resolvePythonVirtualEnvironment } from "./environment.ts";
import type { ShellName } from "./platform.ts";
import { resolveShellSkillPaths } from "./skill-paths.ts";

export interface ShellParams {
	command: string;
	timeout?: number;
	workdir?: string;
}

interface ResolvedShellCommand {
	kind: "resolved";
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	askpass?: Askpass;
	run(command: string, runtime: ExecuteShellRuntime, askpass?: Askpass): Promise<ShellExecutionResult>;
}

export function createShellCalls(remote?: {
	workspace: Pick<SshWorkspace, "platform" | "root" | "shell" | "paths">;
	skills: RemoteSkillSite;
}) {
	const platform = remote?.workspace.platform ?? process.platform;
	const paths = remote?.workspace.paths ?? path;
	// Pi 在 tool_call 和 execute 中使用同一个参数对象。只执行一次已经审批的快照。
	const saved = new WeakMap<ShellParams, ResolvedShellCommand>();

	async function prepare(shell: ShellName, params: ShellParams, ctx: ExtensionContext, signal = ctx.signal): Promise<ResolvedShellCommand | SkillResourceError> {
		const script = await resolveShellSkillPaths(shell, params, ctx, signal, remote?.skills);
		if (script.kind === "error") return script;

		const config = await loadShellToolsConfig();
		const cwd = paths.resolve(remote?.workspace.root ?? ctx.cwd, script.workdir ?? ".");
		const timeout = params.timeout ?? config.default_timeout_seconds;
		const { sessionManager, model, thinkingLevel } = ctx;
		const session = {
			sessionId: sessionManager.getSessionId(),
			...(model && { provider: model.provider, model: model.id }),
			...(thinkingLevel !== undefined && { reasoningLevel: thinkingLevel }),
		};
		const call = { kind: script.kind, command: script.command, cwd };

		if (remote) {
			const { workspace } = remote;
			const { env, environment } = await workspace.shell.prepareEnvironment(shell, cwd, config.python_venv_paths, {
				inherit: config.environment.inherit, removeNames: config.environment.remove_name_regex.map(rule => rule.source), session,
			}, [params.command, script.command], signal);
			return {
				...call, env,
				run(command, runtime) {
					return workspace.shell.runModelShell({ shell, command, cwd, timeout, limits: config.limits, environment }, runtime);
				},
			};
		}

		const sessionFile = sessionManager.getSessionFile();
		const venv = await resolvePythonVirtualEnvironment(cwd, config.python_venv_paths);
		const env = buildExecutionEnvironment({ ...session, ...(sessionFile && { sessionFile }) }, config.environment, venv, path.join(getAgentDir(), "bin"));
		const operations = shell === "bash" ? createLocalBashOperations() : createLocalPowerShellOperations();
		return {
			...call, env,
			run(command, runtime, askpass) {
				return runLocalShell({ command, cwd, env, timeout, limits: config.limits, sessionId: session.sessionId, operations }, runtime, askpass);
			},
		};
	}

	return {
		platform,
		supportsAskpass: !remote && (platform === "linux" || platform === "darwin"),
		prepare,
		save(input: ShellParams, call: ResolvedShellCommand) { saved.set(input, call); },
		async execute(shell: ShellName, input: ShellParams, ctx: ExtensionContext, runtime: ExecuteShellRuntime) {
			const approved = saved.get(input);
			saved.delete(input);
			const call = approved ?? await prepare(shell, input, ctx, runtime.signal);
			return call.kind === "error" ? skillResourceErrorResult(shell, call) : call.run(call.command, runtime, call.askpass);
		},
	};
}

export type ShellCalls = ReturnType<typeof createShellCalls>;
