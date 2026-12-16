import { formatReadModelResult, formatReadPdfModelSummary, formatReadPdfPageMarker } from "../read/presenter.ts";
import type { ReadFileSuccess } from "../read/types.ts";

export function presentReadResult(result: ReadFileSuccess) {
	if (!("media_type" in result)) {
		const text = formatReadModelResult(result);
		return { content: [{ type: "text" as const, text }], structuredContent: text, details: result };
	}
	if (result.media_type === "image") {
		const { data, mime_type: mimeType } = result.image;
		const image = { type: "image" as const, data, mimeType };
		return {
			content: [{ type: "text" as const, text: result.content }, image], details: result,
			structuredContent: { ...image, note: result.content },
		};
	}
	const content = [
		{ type: "text" as const, text: formatReadPdfModelSummary(result) },
		...result.pages.flatMap((page) => [
			{ type: "text" as const, text: formatReadPdfPageMarker(page) },
			{ type: "image" as const, data: page.image.data, mimeType: page.image.mime_type },
		]),
	];
	return { content, details: result, structuredContent: { type: "pdf" as const, content } };
}
