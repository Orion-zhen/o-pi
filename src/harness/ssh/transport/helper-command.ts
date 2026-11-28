import { spawn } from "node:child_process";
import { constants } from "node:os";
import type { Readable } from "node:stream";
import { runCapturedShell } from "../../shell-tools/captured-command.ts";
import { modelShellEnvironment, resolveBashExecutable } from "./helper-environment.ts";
import { stopProcessGroup } from "./helper-jobs.ts";
import type { ModelShellRequest } from "./protocol.ts";

/** exec、模型 Bash 共用进程组生命周期，远端 stdin 保留给控制协议。 */
export async function execute(program: string, args: string[], cwd: string, signal: AbortSignal,
	output: (bytes: Buffer) => Promise<void> | void, environment?: NodeJS.ProcessEnv) {
	const executable = program === "bash" ? resolveBashExecutable() : program;
	signal.throwIfAborted();
	const child = spawn(executable, args, { cwd, env: environment, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	const stop = () => stopProcessGroup(child);
	signal.addEventListener("abort", stop, { once: true });
	const finished = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code, sig) => resolve(code ?? (sig ? 128 + constants.signals[sig] : 1)));
	});
	async function pump(stream: Readable) {
		try { for await (const chunk of stream) await output(chunk); }
		catch (error) { if (!signal.aborted) throw error; }
	}
	try {
		const [code] = await Promise.all([finished, pump(child.stdout), program === "git" ? child.stderr.resume() : pump(child.stderr)]);
		return code;
	} finally { signal.removeEventListener("abort", stop); }
}

export async function modelShell(call: ModelShellRequest, controller: AbortController, bytes: (data: Buffer) => Promise<void>, update: () => Promise<void>) {
	let sending: Promise<void> | undefined;
	const emit = call.live ? (text: string) => {
		// 上一份预览尚未写完时，下一次更新会从最新输出取样。
		if (!sending) {
			sending = bytes(Buffer.from(text)).then(update).finally(() => { sending = undefined; });
			void sending.catch(() => process.exit(1));
		}
	} : undefined;
	const timer = setTimeout(() => controller.abort(new Error(`timeout:${call.timeout}`)), call.timeout * 1000);
	try {
		const result = await runCapturedShell(call.limits, call.timeout, { temporary: true }, async onData => {
			const env = modelShellEnvironment(call.environment);
			const exitCode = await execute("bash", ["--norc", "-c", `exec 2>&1; ${call.command}`], call.cwd, controller.signal, onData, env);
			controller.signal.throwIfAborted();
			return { exitCode };
		}, emit);
		await sending;
		await bytes(Buffer.from(JSON.stringify(result)));
	} finally { clearTimeout(timer); }
}
