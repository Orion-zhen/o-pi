import type { SshWorkspace } from "../ssh/workspace.ts";
import path from "node:path";
import type { Askpass } from "./askpass.ts";
import { createLocalBashOperations, createLocalPowerShellOperations, getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadShellToolsConfig } from "./config.ts";
import { buildExecutionEnvironment, resolvePythonVirtualEnvironment } from "./environment.ts";
import type { ShellName } from "./platform.ts";
import { resolveShellSkillPaths } from "./skill-paths.ts";
import type { RemoteSkillSite } from "../skill-context/resources.ts";

export interface ShellParams {
	command: string;
	timeout?: number;
	workdir?: string;
}

export interface RemoteShellWorkspace extends RemoteSkillSite, Pick<SshWorkspace, "runModelShell"> {
	readonly bash: Pick<SshWorkspace["bash"], "prepareEnvironment">;
	readonly root: string;
}

export async function prepareShellCall(shell: ShellName, params: ShellParams, ctx: ExtensionContext, signal = ctx.signal, remote?: RemoteShellWorkspace) {
	const config = await loadShellToolsConfig();
	const script = await resolveShellSkillPaths(shell, params, ctx, signal, remote);
	if (script.kind === "error") return { ...script, shell };
	const cwd = remote ? path.posix.resolve(remote.root, script.workdir ?? ".") : path.resolve(ctx.cwd, script.workdir ?? ".");
	const call = {
		kind: "resolved" as const, command: script.command, cwd, timeout: params.timeout ?? config.default_timeout_seconds,
		limits: config.limits, sessionId: ctx.sessionManager.getSessionId(),
	};
	const session = {
		sessionId: call.sessionId,
		...(ctx.model === undefined ? {} : { provider: ctx.model.provider, model: ctx.model.id }),
		...(ctx.thinkingLevel === undefined ? {} : { reasoningLevel: ctx.thinkingLevel }),
	};
	if (remote) {
		const environment = await remote.bash.prepareEnvironment(cwd, config.python_venv_paths, {
			inherit: config.environment.inherit, removeNames: config.environment.remove_name_regex.map(rule => rule.source), session,
		}, [params.command, script.command], signal);
		return { ...call, ...environment, runModelShell: remote.runModelShell };
	}
	const sessionFile = ctx.sessionManager.getSessionFile();
	const venv = await resolvePythonVirtualEnvironment(cwd, config.python_venv_paths);
	const env = buildExecutionEnvironment({ ...session, ...(sessionFile && { sessionFile }) }, config.environment, venv, path.join(getAgentDir(), "bin"));
	const operations = shell === "bash" ? createLocalBashOperations() : createLocalPowerShellOperations();
	return { ...call, env, operations };
}

type ShellPreparation = Awaited<ReturnType<typeof prepareShellCall>>;
type ResolvedShellCommand = Extract<ShellPreparation, { kind: "resolved" }> & { askpass?: Askpass };
export type PreparedShellCommand = Extract<ShellPreparation, { kind: "error" }> | ResolvedShellCommand;

// Pi 将同一个校验后的参数对象交给 tool_call 和 execute。快照不随参数序列化。
const saved = new WeakMap<ShellParams, ResolvedShellCommand>();

export function saveShellCall(input: ShellParams, call: ResolvedShellCommand): void {
	saved.set(input, call);
}

export async function takeShellCall(shell: ShellName, params: ShellParams, ctx: ExtensionContext, signal?: AbortSignal, remote?: RemoteShellWorkspace): Promise<PreparedShellCommand> {
	const call = saved.get(params);
	saved.delete(params);
	return call ?? prepareShellCall(shell, params, ctx, signal, remote);
}
