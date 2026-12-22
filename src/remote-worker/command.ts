import { once } from "node:events";
import type { Readable } from "node:stream";
import { getBashConfig, getLoginBashConfig, getPowerShellConfig } from "../harness/platform/process/shell-config.ts";
import { runCapturedShell } from "../harness/tools/shell/captured-command.ts";
import { buildUserEnvironment, resolvePythonVirtualEnvironment } from "../harness/tools/shell/runtime/environment.ts";
import { exitStatus, spawnShell, type ShellChild } from "../harness/tools/shell/runtime/spawn.ts";
import type { ModelShellRequest } from "../harness/workspace/remote/protocol.ts";
import { modelShellEnvironment } from "./environment.ts";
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

export function createWorkerShell(root: string) {
	// Windows 允许只安装 PowerShell，使用 Bash 时再查找。
	const loginBash = process.platform === "win32" ? undefined : getLoginBashConfig();
	const bash = () => loginBash ?? getBashConfig();
	return {
		async manual(command: string, venvPaths: string[], signal: AbortSignal, write: Reply["output"]) {
			const shell = bash();
			const env = buildUserEnvironment(await resolvePythonVirtualEnvironment(root, venvPaths));
			return spawnShell({ shell, command: `exec 2>&1; ${command}`, cwd: root, env }, signal,
				child => streamRemoteProcess(child, write, signal));
		},
		async model(call: ModelShellRequest, signal: AbortSignal, { update, json }: Reply) {
			const shell = call.shell === "bash" ? bash() : getPowerShellConfig();
			const env = modelShellEnvironment(call.shell, call.environment);
			let sending: Promise<void> | undefined;
			const emit = call.live ? (text: string) => {
				// 上一份预览尚未写完时，下一次更新会从最新输出取样。
				sending ??= update(text).finally(() => { sending = undefined; });
			} : undefined;
			const result = await runCapturedShell({ ...call, env, shell }, { temporary: true }, signal, emit);
			return json(result);
		},
	};
}
