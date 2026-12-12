import { convertImageBytesToPng } from "../../../../platform/media/image/convert.ts";
import type { ProcessInlineImage } from "../../read/ports.ts";
import { convertHeicToPng } from "../../../../platform/media/heic/convert.ts";
import { heicHints, isHeicMimeType } from "../../../../platform/media/heic/types.ts";

export const processInlineImage: ProcessInlineImage = async (bytes, mimeType, signal) => {
	signal.throwIfAborted();
	if (isHeicMimeType(mimeType)) {
		const converted = await convertHeicToPng(bytes, signal);
		if ("error" in converted) return undefined;
		return { data: base64(converted.bytes), mimeType: "image/png", hints: heicHints(converted.imageCount) };
	}

	if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mimeType)) return { data: base64(bytes), mimeType, hints: [] };

	const converted = await convertImageBytesToPng(bytes);
	if (converted === null) return undefined;
	return { data: base64(converted), mimeType: "image/png", hints: [`[Image converted from ${mimeType} to image/png.]`] };
};

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}
