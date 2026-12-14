import type { ImageAttachment, TextAttachment } from "@/features/sessions/session-views.ts";
import { decodeFileText, detectFileMedia, FILE_HEADER_SIZE } from "../../../../../harness/platform/media/file-content.ts";
import { convertHeicAttachment } from "./heic-attachment.ts";

// 跨组件挂载保持唯一，局域网 HTTP 不依赖 randomUUID 安全上下文。
let nextAttachmentId = 0;

export async function prepareAttachments(inputs: File[], signal: AbortSignal) {
	const images: ImageAttachment[] = [];
	const files: TextAttachment[] = [];
	for (const file of inputs) {
		signal.throwIfAborted();
		if (file.size === 0) continue;
		const header = new Uint8Array(await file.slice(0, FILE_HEADER_SIZE).arrayBuffer());
		const media = await detectFileMedia(header);
		signal.throwIfAborted();
		if (media.kind === "pdf" || media.kind === "binary") throw new Error(`${file.name}: 不支持二进制附件，请引用后端文件路径。`);
		if (media.kind === "heic") {
			const converted = await convertHeicAttachment(file, signal);
			if ("error" in converted) throw new Error(`${file.name}: ${converted.error}`);
			const data = await imageData(converted.blob, signal);
			images.push({ id: nextAttachmentId++, data, mimeType: "image/png", imageCount: converted.imageCount });
			continue;
		}
		if (media.kind === "image") {
			images.push({ id: nextAttachmentId++, data: await imageData(file, signal), mimeType: media.mime });
			continue;
		}

		let bytes = header;
		if (header.length < file.size) {
			bytes = new Uint8Array(await file.arrayBuffer());
			signal.throwIfAborted();
		}
		const text = await decodeFileText(bytes);
		if (text === undefined) throw new Error(`${file.name}: 不支持二进制附件或无法识别的文本编码，请引用后端文件路径。`);
		files.push({ id: nextAttachmentId++, name: file.name, size: file.size, text });
	}
	return { images, files };
}

async function imageData(blob: Blob, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const reader = new FileReader();
	const abort = () => reader.abort();
	signal.addEventListener("abort", abort, { once: true });
	try {
		const url = await new Promise<string>((resolve, reject) => {
			// readAsDataURL 的成功结果固定为字符串。
			reader.onload = () => resolve(reader.result as string);
			reader.onerror = () => reject(reader.error);
			reader.onabort = () => reject(signal.reason);
			reader.readAsDataURL(blob);
		});
		return url.slice(url.indexOf(",") + 1);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}
