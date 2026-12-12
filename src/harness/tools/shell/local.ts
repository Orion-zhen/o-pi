import path from "node:path";
import { createLocalBashOperations, createLocalPowerShellOperations } from "./runtime/local-operations.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { runCapturedShell } from "./captured-command.ts";
import type { ExecuteShellRuntime } from "./types.ts";
import { withAskpass, type Askpass } from "./runtime/askpass.ts";
import { buildExecutionEnvironment, resolvePythonVirtualEnvironment } from "./runtime/environment.ts";
import type { ShellWorkspace } from "./prepare.ts";

export const prepareLocalShell: ShellWorkspace["prepare"] = async ({ shell, command, cwd, config, timeout, session, hostSessionFile }) => {
	const venv = await resolvePythonVirtualEnvironment(cwd, config.python_venv_paths);
	const env = buildExecutionEnvironment({ ...session, ...(hostSessionFile && { sessionFile: hostSessionFile }) }, config.environment, venv, path.join(getAgentDir(), "bin"));
	const operations = shell === "bash" ? createLocalBashOperations() : createLocalPowerShellOperations();
	function bind(command: string, ask?: Askpass) {
		const prepared = { command, cwd, env, timeout, limits: config.limits, operations: ask ? withAskpass(operations, ask) : operations };
		return ({ toolCallId, signal, onUpdate }: ExecuteShellRuntime) => runCapturedShell(prepared, { sessionId: session.sessionId, toolCallId }, signal, onUpdate);
	}
	return { env, run: bind(command), ...(shell === "bash" && (process.platform === "linux" || process.platform === "darwin") && { withAskpass: bind }) };
};
