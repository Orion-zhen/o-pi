import { isHeicMimeType } from "./heic/types.ts";
import { isInlineImageMime } from "./image/types.ts";

export const FILE_HEADER_SIZE = 8192;

export async function detectFileSignature(bytes: Uint8Array) {
	const { fileTypeFromBuffer } = await import("file-type");
	const type = await fileTypeFromBuffer(bytes);
	// file-type 只匹配 GIF 前三个字节，普通文本必须继续走文本解码。
	if (type?.mime === "image/gif") {
		const signature = new TextDecoder().decode(bytes.subarray(0, 6));
		if (signature !== "GIF87a" && signature !== "GIF89a") return undefined;
	}
	return type;
}

export async function detectFileMedia(header: Uint8Array) {
	const type = await detectFileSignature(header);
	if (!type || type.mime === "application/xml" || type.mime === "application/x-ms-regedit") return { kind: "text" } as const;
	const mime = type.mime === "image/apng" ? "image/png" : type.mime;
	if (isInlineImageMime(mime)) return { kind: "image", mime } as const;
	if (isHeicMimeType(mime)) return { kind: "heic", mime } as const;
	if (mime === "application/pdf") return { kind: "pdf", mime } as const;
	// BM、MZ、ID3 也可能是文本前缀。
	if (header.includes(0)) return { kind: "binary" } as const;
	return { kind: "text" } as const;
}

export async function decodeFileText(bytes: Uint8Array) {
	const utf8 = decode(bytes, "utf-8");
	if (utf8 !== undefined) return utf8;

	const { chardet } = await import("jschardet");
	// 无匹配时返回已排除的 UTF-8，避免探测器默认按 Windows-1252 解码。
	const { encoding } = chardet.detect(bytes, { noMatchEncoding: "utf-8" });
	if (!encoding || encoding === "ascii" || encoding === "utf-8") return undefined;
	// 带 BOM 时探测结果不区分字节序，无 BOM 时标签比 TextDecoder 多一个连字符。
	if (encoding === "UTF-16") return decode(bytes, bytes[0] === 0xfe ? "utf-16be" : "utf-16le");
	return decode(bytes, encoding.replace("utf-16-", "utf-16"));
}

function decode(bytes: Uint8Array, label: string) {
	try {
		const text = new TextDecoder(label, { fatal: true }).decode(bytes);
		return /[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text) ? undefined : text;
	} catch (error) {
		if (error instanceof RangeError || error instanceof TypeError) return undefined;
		throw error;
	}
}
