import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Text } from "@earendil-works/pi-tui";
import { formatGrepCall, formatGrepResult } from "../grep-format.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";
import { fallbackTextResult, textComponent, type TextRenderContext, type ToolResult } from "../../text-result.ts";
import { formatFailureCard, pathArgs } from "./shared.ts";

export function renderGrepCall(args: unknown, theme: Pick<Theme, "fg" | "bold">, context: TextRenderContext): Text {
	const text = textComponent(context.lastComponent);
	text.setText(context.isPartial ? formatGrepCall(args, theme) : "");
	return text;
}

export function renderGrepResult(result: ToolResult, { expanded }: { expanded: boolean }, theme: Pick<Theme, "fg" | "bold">, context: TextRenderContext): Text {
	const text = textComponent(context.lastComponent);
	text.setText(formatGrepResult(result.details, expanded, theme)
		?? formatFailureCard("grep", grepTarget(context.args), result.details, context.args, expanded, theme)
		?? fallbackTextResult(result, expanded, theme));
	return text;
}

function grepTarget(args: unknown): string {
	const record = isPlainRecord(args) ? args : {};
	const query = typeof record.query === "string" ? JSON.stringify(record.query) : "?";
	return `${query} in ${pathArgs(record.path).join(", ")}`;
}
