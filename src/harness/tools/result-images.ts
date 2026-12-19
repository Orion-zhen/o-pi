import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { processImage, type ProcessImageOptions } from "../platform/media/image/process.ts";

type ToolResultContent = TextContent | ImageContent;

export async function normalizeToolResultImages(
	content: ToolResultContent[],
	options: ProcessImageOptions,
): Promise<ToolResultContent[]> {
	if (!content.some((block) => block.type === "image")) {
		return content;
	}

	const normalized: ToolResultContent[] = [];
	let changed = false;

	for (const block of content) {
		if (block.type !== "image") {
			normalized.push(block);
			continue;
		}

		const processed = await processImage(Buffer.from(block.data, "base64"), block.mimeType, options);
		if (!processed.ok) {
			normalized.push({ type: "text", text: processed.message });
			changed = true;
			continue;
		}

		if (processed.data === block.data && processed.mimeType === block.mimeType && processed.hints.length === 0) {
			normalized.push(block);
			continue;
		}

		normalized.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
		if (processed.hints.length > 0) {
			normalized.push({ type: "text", text: processed.hints.join("\n") });
		}
		changed = true;
	}

	return changed ? normalized : content;
}
