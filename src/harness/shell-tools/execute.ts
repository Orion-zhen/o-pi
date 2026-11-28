import { withAskpass } from "../shell-runtime/askpass.ts";
import type { PreparedShellCommand } from "../shell-runtime/prepare.ts";
import { runCapturedShell } from "./captured-command.ts";
import type { ShellExecutionResult, ExecuteShellRuntime } from "./types.ts";

export async function executeShellCommand(prepared: PreparedShellCommand, runtime: ExecuteShellRuntime): Promise<ShellExecutionResult> {
	if (prepared.kind === "error") return skillResourceErrorResult(prepared);
	if ("runModelShell" in prepared) return prepared.runModelShell(prepared, runtime.signal, runtime.onUpdate);
	const operations = prepared.askpass ? withAskpass(prepared.operations, prepared.askpass) : prepared.operations;
	return runCapturedShell(prepared.limits, prepared.timeout, { sessionId: prepared.sessionId, toolCallId: runtime.toolCallId },
		onData => operations.exec(prepared.command, prepared.cwd, {
			onData, env: prepared.env, timeout: prepared.timeout, ...(runtime.signal && { signal: runtime.signal }),
		}), runtime.onUpdate);
}

function skillResourceErrorResult(error: Extract<PreparedShellCommand, { kind: "error" }>): ShellExecutionResult {
	const code = error.code === "invalid-locator" ? "INVALID_SKILL_RESOURCE" : "SKILL_RESOURCE_ACCESS_DENIED";
	return {
		content: [
			`<error tool="${error.shell}" code="${code}">`,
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
