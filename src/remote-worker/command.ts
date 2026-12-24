import { once } from "node:events";
import type { Readable } from "node:stream";
import { getBashConfig, getLoginBashConfig, getPowerShellConfig } from "../harness/platform/process/shell-config.ts";
import { runCapturedShell } from "../harness/tools/shell/captured-command.ts";
import {
	buildExecutionEnvironment, buildUserEnvironment, comparisonKey, compileEnvironmentNamePattern, resolvePythonVirtualEnvironment,
} from "../harness/tools/shell/runtime/environment.ts";
import { exitStatus, spawnShell, type ShellChild } from "../harness/tools/shell/runtime/spawn.ts";
import type { ModelShellRequest, RemoteShellSettings, ShellEnvironmentRequest } from "../harness/workspace/remote/protocol.ts";
import { stopProcessGroup } from "./process-group.ts";
import type { Reply } from "./reply.ts";

/** 逐块等待连接写完，子进程退出后也要发完剩余输出。 */
async function streamRemoteProcess(child: ShellChild, write: Reply["output"], signal: AbortSignal) {
	async function pump(stream: Readable) {
		for await (const chunk of stream) await write(chunk);
	}
	const stop = () => stopProcessGroup(child);
	signal.addEventListener("abort", stop, { once: true });
	try {
		await Promise.all([once(child, "close"), pump(child.stdout), pump(child.stderr)]);
		return exitStatus(child.exitCode, child.signalCode);
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

function modelShellEnvironment(settings: RemoteShellSettings, virtualEnv: string | undefined) {
	return buildExecutionEnvironment(settings.shell, settings.session, {
		inherit: settings.inherit,
		remove_name_regex: settings.removeNames.map(compileEnvironmentNamePattern),
		expose_pi_session_file: false,
	}, virtualEnv);
}

function shellEnvironmentVariables(env: NodeJS.ProcessEnv, names: readonly string[]) {
	const requested = new Set(names.map(comparisonKey));
	const variables: NodeJS.ProcessEnv = Object.create(null);
	for (const [name, value] of Object.entries(env)) {
		if (requested.has(comparisonKey(name))) variables[name] = value;
		else if (name.startsWith("BASH_FUNC_") || name.toUpperCase().startsWith("GIT_")) variables[name] = "";
	}
	return variables;
}

export function createWorkerShell(root: string) {
	// Windows 允许只安装 PowerShell，使用 Bash 时再查找。
	const loginBash = process.platform === "win32" ? undefined : getLoginBashConfig();
	const shells = { bash: () => loginBash ?? getBashConfig(), powershell: getPowerShellConfig };
	return {
		readEnvironment(names: readonly string[]) {
			return Object.fromEntries(names.filter(name => Object.hasOwn(process.env, name)).map(name => [name, process.env[name]]));
		},
		async prepare(request: ShellEnvironmentRequest, { json }: Reply) {
			const virtualEnv = await resolvePythonVirtualEnvironment(request.cwd, request.venvPaths);
			const env = modelShellEnvironment(request, virtualEnv);
			await json(shellEnvironmentVariables(env, request.names));
			return virtualEnv;
		},
		async manual(command: string, venvPaths: string[], signal: AbortSignal, write: Reply["output"]) {
			const shell = shells.bash();
			const env = buildUserEnvironment(await resolvePythonVirtualEnvironment(root, venvPaths));
			return spawnShell({ shell, command: `exec 2>&1; ${command}`, cwd: root, env }, signal,
				child => streamRemoteProcess(child, write, signal));
		},
		async model(call: ModelShellRequest, signal: AbortSignal, { update, json }: Reply) {
			const shell = shells[call.shell]();
			const env = modelShellEnvironment(call, call.virtualEnv);
			let sending: Promise<void> | undefined;
			function emit(text: string) {
				// 上一份预览尚未写完时，下一次更新会从最新输出取样。
				sending ??= update(text).finally(() => { sending = undefined; });
			}
			const result = await runCapturedShell({ ...call, env, shell }, { temporary: true }, signal, emit);
			return json(result);
		},
	};
}
