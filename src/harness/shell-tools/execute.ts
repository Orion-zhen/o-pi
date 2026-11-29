import type { BashOperations } from "@earendil-works/pi-coding-agent";
import type { ShellLimits } from "../shell-runtime/config.ts";
import { withAskpass, type Askpass } from "../shell-runtime/askpass.ts";
import type { ShellName } from "../shell-runtime/platform.ts";
import type { SkillResourceError } from "../skill-context/resources.ts";
import { runCapturedShell } from "./captured-command.ts";
import type { ShellExecutionResult, ExecuteShellRuntime } from "./types.ts";

export function runLocalShell(prepared: { command: string; cwd: string; env: NodeJS.ProcessEnv; operations: BashOperations; limits: ShellLimits; timeout: number; sessionId: string }, runtime: ExecuteShellRuntime, askpass?: Askpass) {
	const operations = askpass ? withAskpass(prepared.operations, askpass) : prepared.operations;
	return runCapturedShell(prepared.limits, prepared.timeout, { sessionId: prepared.sessionId, toolCallId: runtime.toolCallId },
		onData => operations.exec(prepared.command, prepared.cwd, {
			onData, env: prepared.env, timeout: prepared.timeout, ...(runtime.signal && { signal: runtime.signal }),
		}), runtime.onUpdate);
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
