import type { BashOperations } from "./runtime/local-operations.ts";
import { ShellTimeoutError } from "./runtime/wait-process.ts";

export interface ShellCommand {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	operations: BashOperations;
	timeout: number;
}

type ShellOutcome =
	| { status: "exited"; exit_code: number }
	| { status: "aborted" | "timed_out"; exit_code: null }
	| { status: "timed_out"; exit_code: number; shell_exit_after_seconds: number };

export async function executeShell({ command, cwd, env, operations, timeout }: ShellCommand, onData: (bytes: Buffer) => void, signal?: AbortSignal): Promise<ShellOutcome> {
	try {
		const { exitCode } = await operations.exec(command, cwd, { env, timeout, onData, ...(signal && { signal }) });
		return { status: "exited", exit_code: exitCode };
	} catch (error) {
		if (signal?.aborted && error === signal.reason) return { status: "aborted", exit_code: null };
		if (!(error instanceof ShellTimeoutError)) throw error;
		const { shellExit } = error;
		return shellExit ? { status: "timed_out", exit_code: shellExit.exitCode, shell_exit_after_seconds: shellExit.afterSeconds }
			: { status: "timed_out", exit_code: null };
	}
}
