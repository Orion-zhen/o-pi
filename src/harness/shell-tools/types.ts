import type { ShellExecutionResult } from "./output-schema.ts";

export type { ShellExecutionResult };
export type ShellToolDetails = ShellExecutionResult["details"];
export type ShellRunStatus = ShellToolDetails["status"];
export type ShellOutputState = ShellToolDetails["output_state"];
export type ShellOutputFormat = ShellToolDetails["output_format"];

export type ExecuteShellRuntime = {
	toolCallId: string;
	signal?: AbortSignal;
	onUpdate?: (content: string) => void;
};

export type CapturedPreview =
	| { kind: "complete"; bytes: Buffer }
	| { kind: "split"; head: Buffer; tail: Buffer; omittedBytes: number };

export interface CapturedOutput {
	preview: CapturedPreview;
	totalBytes: number;
	totalLines: number;
	log: { full_output_path: string } | { full_output_error: string };
	captureComplete: boolean;
	binary: boolean;
}
