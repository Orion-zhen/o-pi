import type { ToolInfo } from "../discovery/directory.ts";
import { Type } from "typebox";

import { workspaceRegistrar, type AddWorkspaceTool, type ToolTelemetrySink } from "../register.ts";
import { workspaceShells } from "./runtime/platform.ts";
import type { ShellCalls } from "./prepare.ts";
import { shellOutputSchema } from "./output/schema.ts";
import { shellTelemetry } from "./telemetry.ts";
import type { ShellToolDetails } from "./types.ts";

const shellParameters = Type.Object(
	{
		command: Type.String({ description: "Shell command." }),
		timeout: Type.Optional(
			Type.Number({
				description: "Seconds.",
				exclusiveMinimum: 0,
				maximum: 86_400,
			}),
		),
		workdir: Type.Optional(Type.String({ description: "Working directory; defaults to current workspace." })),
	},
	{ additionalProperties: false },
);

export function bindShellTools(add: AddWorkspaceTool, shell: ShellCalls, telemetry?: ToolTelemetrySink) {
	const registerTool = workspaceRegistrar(add, telemetry);
	const shells = workspaceShells(shell.platform);
	for (const name of shells) {
		registerTool<typeof shellParameters, NativeShellDetails | undefined>({
			tool: {
				name, label: name,
				defaultActive: name === shells[0],
				description: `Run commands in ${name}.`,
				promptSnippet: `run commands in ${name}`,
				promptGuidelines: [`Use ${name} only when no dedicated tool applies.`],
				parameters: shellParameters,
				outputSchema: shellOutputSchema,
				executionMode: "sequential",
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					const result = await shell.execute(name, params, ctx, {
						toolCallId,
						...(signal !== undefined ? { signal } : {}),
						...(onUpdate ? { onUpdate: (text) => onUpdate({ content: [{ type: "text", text }], details: undefined }) } : {}),
					});
					return {
						content: [{ type: "text", text: result.content }],
						details: withNativeShellDetails(result.details),
						structuredContent: result.structuredContent,
						isError: result.details.status !== "exited" || result.details.exit_code !== 0,
					};
				},
			},
			repair: { singleStringField: "command" },
			telemetry: shellTelemetry,
		});
	}
}

type NativeShellDetails = ShellToolDetails & { fullOutputPath?: string; fullOutputError?: string; truncation?: ReturnType<typeof pseudoTruncation> };

function withNativeShellDetails(details: ShellToolDetails): NativeShellDetails {
	const result: NativeShellDetails = { ...details };
	if (details.full_output_path !== undefined) result.fullOutputPath = details.full_output_path;
	if (details.full_output_error !== undefined) result.fullOutputError = details.full_output_error;
	if (details.output_state === "truncated" || details.output_state === "capture_truncated") {
		result.truncation = pseudoTruncation(details);
	}
	return result;
}

function pseudoTruncation(details: ShellToolDetails) {
	return {
		content: "",
		truncated: true,
		truncatedBy: "bytes",
		totalLines: Math.max(details.total_lines, details.returned_lines),
		totalBytes: Math.max(details.total_bytes, details.returned_bytes),
		outputLines: details.returned_lines,
		outputBytes: details.returned_bytes,
		lastLinePartial: false,
		firstLineExceedsLimit: false,
		maxLines: details.returned_lines,
		maxBytes: details.returned_bytes,
	};
}

// 保留不可用项的展示信息，不为它创建本机执行器。
export const unavailablePowerShell: ToolInfo = {
	name: "powershell", exposure: "direct", sourceInfo: { path: "builtin:powershell", source: "builtin", scope: "temporary", origin: "top-level" },
	description: "Execute a PowerShell command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.",
	promptGuidelines: ["You can inspect PI_* environment variables for current model and session details."],
	parameters: Type.Object({ command: Type.String({ description: "Shell command to execute" }), timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })) }),
	outputSchema: Type.Object({ output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }), truncated: Type.Boolean(),
		full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
		full_output_error: Type.Optional(Type.String({ description: "Why the full output could not be saved, when truncated and saving failed" })),
		exit_code: Type.Number(), wall_time_seconds: Type.Number(),
	}),
};
