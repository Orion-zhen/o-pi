import { stripVTControlCharacters } from "node:util";

import { countLogicalLines, renderTruncatedPreview, renderSplitPreview } from "./preview.ts";
import { decodeUtf8Prefix, trimLeadingUtf8Continuation } from "./utf8.ts";
import type { ShellOutcome } from "../execute.ts";
import type { CapturedPreview, ShellOutputFormat, ShellToolDetails } from "../types.ts";

export function renderModelPreview(preview: CapturedPreview, binary: boolean, budget: number, failed: boolean) {
	function result(body: string, format: ShellOutputFormat, state: "complete" | "compacted" | "truncated") {
		const returnedBytes = Buffer.byteLength(body);
		if (returnedBytes > budget) throw new Error("Bash output preview exceeded its byte budget.");
		return { body, state, output_format: format, returned_bytes: returnedBytes, returned_lines: countLogicalLines(body) };
	}
	if (preview.kind === "complete") {
		const text = preview.bytes.toString("utf8");
		const format = binary ? "binary" : detectOutputFormat(text);
		const cleaned = cleanForModel(text, format);
		if (Buffer.byteLength(cleaned.text) <= budget) return result(cleaned.text, format, cleaned.compacted ? "compacted" : "complete");
		return result(renderTruncatedPreview(cleaned.text, format, budget, failed), format, "truncated");
	}
	const head = decodeUtf8Prefix(preview.head);
	const tail = trimLeadingUtf8Continuation(preview.tail).toString("utf8");
	const format = binary ? "binary" : detectOutputFormat(tail ? `${head}\n${tail}` : head);
	const body = renderSplitPreview(cleanForModel(head, format).text, cleanForModel(tail, format).text, preview.omittedBytes, format, budget, failed);
	return result(body, format, "truncated");
}

export function cleanForModel(text: string, format: ShellOutputFormat): { text: string; compacted: boolean } {
	const progress = foldCarriageProgress(stripVTControlCharacters(text).replace(/\r\n/g, "\n"));
	const value = progress.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
	if (format !== "text") return { text: value, compacted: progress.compacted };
	const lines = value.split("\n");
	const result: string[] = [];
	let start = 0, compacted = progress.compacted;
	for (const [index, line] of lines.entries()) {
		if (line === lines[index + 1]) continue;
		const count = index - start + 1;
		result.push(line);
		if (count >= 3) {
			result.push(line === "" ? "" : `[same line repeated ${count - 1} more times]`);
			compacted = true;
		} else if (count === 2) result.push(line);
		start = index + 1;
	}
	return { text: result.join("\n"), compacted };
}

function detectOutputFormat(text: string): ShellOutputFormat {
	const trimmed = stripVTControlCharacters(text).trimStart();
	if (/^(diff --git |--- .+\n\+\+\+ |@@ )/m.test(trimmed)) return "diff";
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
	if (trimmed.startsWith("<") && /<([A-Za-z_:][\w:.-]*)(\s|>|\/>)/.test(trimmed.slice(0, 200))) return "xml";
	return "text";
}

export function formatHeader(
	outcome: ShellOutcome,
	details: Pick<ShellToolDetails, "duration_ms" | "output_state" | "full_output_path" | "full_output_error">,
): string {
	const duration = (details.duration_ms / 1000).toFixed(2);
	const outputTruncated = details.output_state === "truncated" || details.output_state === "capture_truncated";
	const fullPart = details.full_output_error !== undefined ? ` full_error=${JSON.stringify(details.full_output_error)}`
		: outputTruncated && details.full_output_path ? ` full=${details.full_output_path}` : "";
	const status = outcome.status === "exited" ? `exit=${outcome.exit_code}` : outcome.status === "timed_out" ? "timeout" : "aborted";
	const shellExit = "shell_exit_after_seconds" in outcome
		? ` shell_exit=${outcome.exit_code} shell_exit_after=${outcome.shell_exit_after_seconds}s background_output=true` : "";
	return `[${status}${shellExit} duration=${duration}s output=${details.output_state}${fullPart}]`;
}

function foldCarriageProgress(text: string): { text: string; compacted: boolean } {
	if (!text.includes("\r")) return { text, compacted: false };
	const lines = text.split("\n").map((line) => {
		const finalSeparator = line.lastIndexOf("\r");
		if (finalSeparator === -1) return line;
		const omitted = line.split("\r").length - 1;
		return `${line.slice(finalSeparator + 1)} [${omitted} progress updates omitted]`;
	});
	return { text: lines.join("\n"), compacted: true };
}
