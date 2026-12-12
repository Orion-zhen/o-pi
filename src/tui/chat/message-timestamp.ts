import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { visibleWidth } from "@earendil-works/pi-tui";
import { getAssistantPerformance, type AssistantPerformance } from "../../harness/message-performance/types.ts";

interface MessageTimestampStyles {
	dim(text: string): string;
	userBackground(text: string): string;
	customBackground(text: string): string;
}

let styles: MessageTimestampStyles | undefined;
export function configureMessageTimestampRenderer(next?: MessageTimestampStyles) { styles = next; }

/** 按本地时区生成固定宽度时间戳。 */
function formatMessageTimestamp(timestamp: number): string | undefined {
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return undefined;
	return `[${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}]`;
}

/** TPS 使用最后一个正文块的独立结果，TTFT 保留请求级口径。 */
function formatAssistantPerformance(performance: AssistantPerformance | undefined, blockIndex: number, hideThinking: boolean): string | undefined {
	const speed = performance?.bodyTps[blockIndex];
	const ttftMs = hideThinking ? performance?.ttftWithoutThinkingMs : performance?.ttftWithThinkingMs;
	if (speed == null || ttftMs == null) return undefined;
	const tps = speed.toFixed(speed >= 100 ? 0 : 1);
	const ttft = ttftMs < 1_000 ? `${Math.round(ttftMs)}ms` : `${(ttftMs / 1_000).toFixed(ttftMs < 10_000 ? 2 : 1)}s`;
	return `[TPS: ${tps}, TTFT: ${ttft}]`;
}

export function userTimestamp(lines: readonly string[], width: number, time: number | undefined, pad: number) {
	return time === undefined ? lines : insertTimestamp(lines, width, time, pad, styles?.userBackground, true);
}

export function assistantTimestamp(lines: readonly string[], width: number, message: AssistantMessage | undefined, pad: number, streaming: boolean, hideThinking: boolean) {
	if (!styles || !message) return lines;
	const index = message.content.findLastIndex(block => block.type === "text" && block.text.trim().length > 0);
	if (index < 0) return lines;
	const label = streaming || ["pending", "error", "aborted"].includes(message.stopReason) ? undefined
		: formatAssistantPerformance(getAssistantPerformance(message), index, hideThinking);
	return insertTimestamp(lines, width, message.timestamp, pad, undefined, false, label);
}

function insertTimestamp(
	lines: readonly string[],
	width: number,
	timestamp: number,
	paddingX: number,
	background: ((text: string) => string) | undefined,
	beforeBottomPadding: boolean,
	prefix?: string,
): readonly string[] {
	const currentStyles = styles;
	const timestampLabel = formatMessageTimestamp(timestamp);
	if (currentStyles === undefined || timestampLabel === undefined || lines.length === 0) return lines;

	const safeWidth = Math.max(1, Math.floor(width));
	const combinedLabel = prefix === undefined ? timestampLabel : `${prefix}${timestampLabel}`;
	const label = visibleWidth(combinedLabel) <= safeWidth ? combinedLabel : timestampLabel;
	const labelWidth = visibleWidth(label);
	if (labelWidth > safeWidth) return lines;
	const leftWidth = Math.max(0, safeWidth - paddingX - labelWidth);
	const rightWidth = Math.max(0, safeWidth - leftWidth - labelWidth);
	const line = `${" ".repeat(leftWidth)}${currentStyles.dim(label)}${" ".repeat(rightWidth)}`;
	const renderedLine = background?.(line) ?? line;
	const result = [...lines];
	result.splice(beforeBottomPadding ? Math.max(0, result.length - 1) : result.length, 0, renderedLine);
	return result;
}

export function userMessageText(message: UserMessage): string {
	return typeof message.content === "string"
		? message.content
		: message.content.flatMap((content) => content.type === "text" ? [content.text] : []).join("");
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}
