import type { ShellExecutionResult } from "./output-schema.ts";

export type { ShellExecutionResult };
export type ShellToolDetails = ShellExecutionResult["details"];
export type ShellOutputFormat = ShellToolDetails["output_format"];

export type ExecuteShellRuntime = {
	toolCallId: string;
	signal?: AbortSignal;
	onUpdate?: (content: string) => void;
};

export type CapturedPreview =
	| { kind: "complete"; bytes: Buffer }
	| { kind: "split"; head: Buffer; tail: Buffer; omittedBytes: number };
