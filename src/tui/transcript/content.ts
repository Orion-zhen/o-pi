import { skillMarkdown } from "../../client/chat/skill-message.ts";
import type { MessageContent, MessageImage, ToolResultView } from "../../protocol/messages.ts";
import { isRecord } from "../../harness/platform/record.ts";

function contentText(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(contentText).join("\n");
	if (isRecord(value)) {
		if (value.type === "text" && typeof value.text === "string") return value.text;
		if (value.type === "image") return "[图片]";
	}
	return JSON.stringify(value, null, 2) ?? "";
}

export function messageParts(content: MessageContent) {
	if (typeof content === "string") return [content];
	// 纯文本块共用一段 Markdown，含图时按原顺序排版。
	if (content.every(block => block.type === "text")) return [content.map(block => block.text).join("\n")];
	return content.map(block => block.type === "text" ? block.text : block);
}

function isImage(value: unknown): value is MessageImage {
	return isRecord(value) && value.type === "image" && typeof value.imageId === "string" && typeof value.mimeType === "string";
}

export function toolPreview(result: ToolResultView | undefined) {
	const images: MessageImage[] = [];
	if (!result) return { text: "", images };
	if (Array.isArray(result.content)) {
		const parts: unknown[] = [];
		for (const part of result.content) {
			if (isImage(part)) images.push(part);
			else parts.push(part);
		}
		if (images.length) return { text: contentText(parts), images };
	}
	return { text: toolOutputText(result), images };
}

export function toolOutputText(result: ToolResultView): string {
	if (result.view === "skill") return skillMarkdown(result.content, result.details);
	if (result.view === "subagent") {
		const { task, warnings, output, error } = result.details;
		return [task, ...warnings, output, error].filter(Boolean).join("\n");
	}
	if (result.view === "diff") return result.details.diff;
	return contentText(result.content) || result.error;
}
