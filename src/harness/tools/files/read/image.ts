import { isInlineImageMime } from "../../../platform/media/image/types.ts";
import { convertImageBytesToPng } from "../../../platform/media/image/convert.ts";
import { convertHeicToPng } from "../../../platform/media/heic/convert.ts";
import { heicHints, isHeicMimeType } from "../../../platform/media/heic/types.ts";

export async function processInlineImage(bytes: Uint8Array, mimeType: string, signal: AbortSignal) {
	signal.throwIfAborted();
	if (isHeicMimeType(mimeType)) {
		const converted = await convertHeicToPng(bytes, signal);
		if ("error" in converted) return undefined;
		return { data: base64(converted.bytes), mimeType: "image/png", hints: heicHints(converted.imageCount) };
	}

	if (isInlineImageMime(mimeType)) return { data: base64(bytes), mimeType, hints: [] };

	const converted = await convertImageBytesToPng(bytes);
	if (converted === null) return undefined;
	return { data: base64(converted), mimeType: "image/png", hints: [`[Image converted from ${mimeType} to image/png.]`] };
}

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}
