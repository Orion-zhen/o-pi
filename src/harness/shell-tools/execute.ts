import type { BashOperations } from "@earendil-works/pi-coding-agent";
import type { ShellLimits } from "../shell-runtime/config.ts";
import type { ShellName } from "../shell-runtime/platform.ts";
import type { SkillResourceError } from "../skill-context/resources.ts";
import type { ShellExecutionResult } from "./types.ts";

export interface ShellCommand {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	operations: BashOperations;
	timeout: number;
	limits: ShellLimits;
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

export function skillResourceErrorResult(shell: ShellName, error: SkillResourceError): ShellExecutionResult {
	const code = error.code === "invalid-locator" ? "INVALID_SKILL_RESOURCE" : "SKILL_RESOURCE_ACCESS_DENIED";
	return {
		content: [
			`<error tool="${shell}" code="${code}">`,
			escapeXmlText(error.message),
			`Path: ${escapeXmlText(error.path)}`,
			"</error>",
		].join("\n"),
		structuredContent: {
			output: error.message, status: "exited", exit_code: 126,
			wall_time_seconds: 0, truncated: false, capture_complete: true,
		},
		details: {
			status: "exited",
			exit_code: 126,
			duration_ms: 0,
			output_state: "complete",
			output_format: "text",
			total_lines: 0,
			returned_lines: 0,
			total_bytes: 0,
			returned_bytes: 0,
			capture_complete: true,
		},
	};
}

function escapeXmlText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
