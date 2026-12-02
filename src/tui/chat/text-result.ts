import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { cleanText } from "../components/text.ts";

export type ToolResult = Pick<AgentToolResult<unknown>, "content" | "details">;

export interface TextRenderContext {
	args: unknown;
	lastComponent: unknown;
	cwd: string;
	isPartial: boolean;
}

export function textComponent(lastComponent: unknown): Text {
	return lastComponent instanceof Text ? lastComponent : new Text("", 0, 0);
}

/** Pi 的取消和参数错误只有正文。历史结果不符合当前卡片格式时也保留正文。 */
export function fallbackTextResult(result: ToolResult, expanded: boolean, theme: Pick<Theme, "fg">, limit = 10): string {
	const output = result.content.flatMap(item => item.type === "text" ? [cleanText(item.text)] : []).join("\n").trim();
	if (!output) return "";
	const lines = output.split("\n");
	const visible = expanded ? lines : lines.slice(0, limit);
	const text = visible.map(line => theme.fg("toolOutput", line)).join("\n");
	const remaining = lines.length - visible.length;
	return remaining ? text + theme.fg("muted", `\n... (${remaining} more lines)`) : text;
}
