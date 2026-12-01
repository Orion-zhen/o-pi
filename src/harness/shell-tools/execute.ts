import type { BashOperations } from "@earendil-works/pi-coding-agent";

export interface ShellCommand {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	operations: BashOperations;
	timeout: number;
}

type ShellOutcome =
	| { status: "exited"; exit_code: number | null }
	| { status: "aborted" | "timed_out"; exit_code: null }
	| { status: "timed_out"; exit_code: number; shell_exit_after_seconds: number };

export async function executeShell({ command, cwd, env, operations, timeout }: ShellCommand, onData: (bytes: Buffer) => void, signal?: AbortSignal): Promise<ShellOutcome> {
	try {
		const { exitCode } = await operations.exec(command, cwd, { env, timeout, onData, ...(signal && { signal }) });
		return { status: "exited", exit_code: exitCode };
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		if (error.message === "aborted") return { status: "aborted", exit_code: null };
		if (error.message !== `timeout:${timeout}`) throw error;
		// SDK 未导出超时错误类型。只有主 shell 已退出时才附带退出诊断。
		const { shellExit } = error as Error & { shellExit?: { exitCode: number; afterSeconds: number } };
		return shellExit ? { status: "timed_out", exit_code: shellExit.exitCode, shell_exit_after_seconds: shellExit.afterSeconds }
			: { status: "timed_out", exit_code: null };
	}
}
