import { skillMarkdown } from "../../harness/runtime/presentation/messages/skill-facts.ts";
import type { MessageImage, ToolResultView } from "../../harness/runtime/presentation/messages/types.ts";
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

function isImage(value: unknown): value is MessageImage {
	return isRecord(value) && value.type === "image" && typeof value.imageId === "string" && typeof value.mimeType === "string";
}

export function inlineContent(value: unknown, fallback?: () => string): (string | MessageImage)[] {
	if (Array.isArray(value) && value.some(isImage)) return value.map(part => isImage(part) ? part : contentText(part));
	return [fallback ? fallback() : contentText(value)];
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
