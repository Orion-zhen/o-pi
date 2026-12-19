import type { ShellCommand } from "./runtime/spawn.ts";
import { runShell, ShellTimeoutError } from "./runtime/wait-process.ts";

export type ShellOutcome =
	| { status: "exited"; exit_code: number }
	| { status: "aborted" | "timed_out"; exit_code: null }
	| { status: "timed_out"; exit_code: number; shell_exit_after_seconds: number };

export async function executeShell(command: ShellCommand & { timeout: number }, onData: (bytes: Buffer) => void, signal?: AbortSignal): Promise<ShellOutcome> {
	try {
		const exitCode = await runShell(command, onData, signal, command.timeout);
		return { status: "exited", exit_code: exitCode };
	} catch (error) {
		if (signal?.aborted && error === signal.reason) return { status: "aborted", exit_code: null };
		if (!(error instanceof ShellTimeoutError)) throw error;
		const { shellExit } = error;
		return shellExit ? { status: "timed_out", exit_code: shellExit.exitCode, shell_exit_after_seconds: shellExit.afterSeconds }
			: { status: "timed_out", exit_code: null };
	}
}
