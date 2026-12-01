import { getShellConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/utils/shell.js";
import { createLocalBashOperations } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/bash.js";
import { createLocalPowerShellOperations } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/powershell.js";
import { spawn } from "node:child_process";
import { constants } from "node:os";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { runCapturedShell } from "../harness/shell-tools/captured-command.ts";
import { modelShellEnvironment } from "./environment.ts";
import { stopProcessGroup } from "./process-group.ts";
import type { ModelShellRequest } from "../harness/remote-workspaces/protocol.ts";
import type { Reply } from "./stdio.ts";

/** 手动 Bash 等待每块输出写入连接，避免慢连接积压。 */
export async function executeBash(executable: string | undefined, command: string, cwd: string, signal: AbortSignal,
	output: (bytes: Buffer) => Promise<void>) {
	signal.throwIfAborted();
	const config = getShellConfig(executable);
	const script = `exec 2>&1; ${command}`;
	const options = { cwd, detached: process.platform !== "win32", windowsHide: true };
	const child = config.commandTransport === "stdin"
		? spawn(config.shell, config.args, { ...options, stdio: "pipe" })
		: spawn(config.shell, [...config.args, script], { ...options, stdio: ["ignore", "pipe", "pipe"] });
	const stop = () => stopProcessGroup(child);
	signal.addEventListener("abort", stop, { once: true });
	const finished = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code: number | null, sig: NodeJS.Signals | null) => resolve(code ?? (sig ? 128 + constants.signals[sig] : 1)));
	});
	async function pump(stream: Readable) {
		try { for await (const chunk of stream) await output(chunk); }
		catch (error) { if (!signal.aborted) throw error; }
	}
	try {
		const sendScript = child.stdin && pipeline([script], child.stdin).catch(error => { if (!signal.aborted) throw error; });
		const [code] = await Promise.all([finished, pump(child.stdout), pump(child.stderr), sendScript]);
		return code;
	} catch (error) {
		stop();
		throw error;
	} finally { signal.removeEventListener("abort", stop); }
}

export function createModelShell(bashPath: string | undefined) {
	const shells = {
		bash: createLocalBashOperations(bashPath === undefined ? undefined : { shellPath: bashPath }),
		powershell: createLocalPowerShellOperations(),
	};
	return async (call: ModelShellRequest, signal: AbortSignal, { output, update, json }: Reply) => {
		const shell = call?.shell;
		if (shell !== "bash" && shell !== "powershell") throw new Error("Unknown model shell");
		const operations = shells[shell];
		const env = modelShellEnvironment(call.environment);
		let sending: Promise<void> | undefined;
		const emit = call.live ? (text: string) => {
			// 上一份预览尚未写完时，下一次更新会从最新输出取样。
			sending ??= output(Buffer.from(text)).then(update).finally(() => { sending = undefined; });
		} : undefined;
		const result = await runCapturedShell({ ...call, env, operations }, { temporary: true }, signal, emit).finally(() => sending);
		return json(result);
	};
}
