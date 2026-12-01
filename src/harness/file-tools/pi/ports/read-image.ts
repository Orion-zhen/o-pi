import { convertToPng } from "@earendil-works/pi-coding-agent";
import type { ProcessInlineImage } from "../../read/ports.ts";
import { convertHeicToPng } from "../../../media/heic-convert.ts";
import { heicHints, isHeicMimeType } from "../../../media/heic.ts";

export const processInlineImage: ProcessInlineImage = async (bytes, mimeType, signal) => {
	signal.throwIfAborted();
	if (isHeicMimeType(mimeType)) {
		const converted = await convertHeicToPng(bytes, signal);
		if ("error" in converted) return undefined;
		return { data: base64(converted.bytes), mimeType: "image/png", hints: heicHints(converted.imageCount) };
	}

	const data = base64(bytes);
	if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mimeType)) return { data, mimeType, hints: [] };

	const converted = await convertToPng(data, mimeType);
	if (converted === null) return undefined;
	return { data: converted.data, mimeType: converted.mimeType, hints: [`[Image converted from ${mimeType} to ${converted.mimeType}.]`] };
};

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}
