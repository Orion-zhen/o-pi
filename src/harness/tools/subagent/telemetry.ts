import { GENERAL_AGENT } from "./constants.ts";
import { lineCount } from "../../observability/telemetry/projection.ts";
import type { ToolTelemetry } from "../../observability/telemetry/types.ts";
import type { SubagentCompletedResult, SubagentTask } from "./types.ts";

export const subagentTelemetry = {
	input({ task, profile, cwd }) {
		return {
			fields: { input_agent: profile ?? GENERAL_AGENT, input_task_chars: task.length, input_task_lines: lineCount(task) },
			...(cwd !== undefined && { targets: [{ kind: "directory", value: cwd }] }),
		};
	},
	result({ durationMs, usage }) {
		return { fields: { duration_ms: durationMs, input_tokens: usage.input, output_tokens: usage.output } };
	},
} satisfies ToolTelemetry<SubagentTask, SubagentCompletedResult>;
