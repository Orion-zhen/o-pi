import path from "node:path";
import { hostServices } from "../../platform/process/host-services.ts";
import { getBashConfig, getPowerShellConfig } from "../../platform/process/shell-config.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { runCapturedShell } from "./captured-command.ts";
import type { ShellBackend } from "./prepare.ts";
import { withAskpass, type Askpass } from "./runtime/askpass.ts";
import { loadShellToolsConfig } from "./runtime/config.ts";
import { applySystemProxy, buildExecutionEnvironment, buildUserEnvironment, resolvePythonVirtualEnvironment } from "./runtime/environment.ts";
import { runShell } from "./runtime/wait-process.ts";
import type { ExecuteShellRuntime } from "./types.ts";

const runUserBash: ShellBackend["runUserBash"] = async (command, { cwd, signal }, onData) => {
	const config = await loadShellToolsConfig();
	const shell = getBashConfig(config.bash_path);
	const venv = await resolvePythonVirtualEnvironment(cwd, config.python_venv_paths);
	const env = buildUserEnvironment(venv, path.join(getAgentDir(), "bin"));
	return runShell({ shell, command, cwd, env }, onData, signal);
};

const prepare: ShellBackend["prepare"] = async ({ shell: name, command, cwd, config, timeout, session, hostSessionFile, signal }) => {
	const shell = name === "bash" ? getBashConfig(config.bash_path) : getPowerShellConfig();
	const venv = await resolvePythonVirtualEnvironment(cwd, config.python_venv_paths);
	const env = buildExecutionEnvironment(name, { ...session, sessionFile: hostSessionFile }, config.environment, venv, path.join(getAgentDir(), "bin"));
	if (hostServices && config.environment.inherit) {
		await applySystemProxy(env, config.environment.remove_name_regex, hostServices.resolveProxy, signal);
	}
	signal?.throwIfAborted();
	const prepared = { shell, cwd, timeout, limits: config.limits };
	function capture(command: string, env: NodeJS.ProcessEnv, { toolCallId, signal, onUpdate }: ExecuteShellRuntime) {
		return runCapturedShell({ ...prepared, command, env }, { sessionId: session.sessionId, toolCallId }, signal, onUpdate);
	}
	const run = (runtime: ExecuteShellRuntime) => capture(command, env, runtime);
	if (name !== "bash" || (process.platform !== "linux" && process.platform !== "darwin")) return { env, run };
	return {
		env, run,
		withAskpass(script: string, ask: Askpass) {
			return (runtime: ExecuteShellRuntime) => withAskpass(ask, runtime.signal, extra => capture(script, { ...env, ...extra }, runtime));
		},
	};
};

export const localShell = { prepare, runUserBash };
