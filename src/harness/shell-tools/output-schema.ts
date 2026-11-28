import { Type, type Static } from "typebox";

const status = Type.Union([Type.Literal("exited"), Type.Literal("timed_out"), Type.Literal("aborted")]);
export const shellOutputSchema = Type.Object({
	output: Type.String(),
	status,
	exit_code: Type.Union([Type.Integer(), Type.Null()]),
	shell_exit_after_seconds: Type.Optional(Type.Number()),
	wall_time_seconds: Type.Number(),
	truncated: Type.Boolean(),
	capture_complete: Type.Boolean(),
	full_output_path: Type.Optional(Type.String()),
	full_output_error: Type.Optional(Type.String()),
});

export type ShellStructuredOutput = Static<typeof shellOutputSchema>;

const details = Type.Object({
	status, exit_code: Type.Optional(Type.Integer()), shell_exit_after_seconds: Type.Optional(Type.Number()),
	duration_ms: Type.Number(),
	output_state: Type.Union([Type.Literal("complete"), Type.Literal("compacted"), Type.Literal("truncated"), Type.Literal("capture_truncated")]),
	output_format: Type.Union([Type.Literal("text"), Type.Literal("json"), Type.Literal("xml"), Type.Literal("diff"), Type.Literal("binary")]),
	total_lines: Type.Number(), returned_lines: Type.Number(), total_bytes: Type.Number(), returned_bytes: Type.Number(),
	full_output_path: Type.Optional(Type.String()), full_output_error: Type.Optional(Type.String()), capture_complete: Type.Boolean(),
});
export const shellResultSchema = Type.Object({ content: Type.String(), details, structuredContent: shellOutputSchema });
export type ShellExecutionResult = Static<typeof shellResultSchema>;
