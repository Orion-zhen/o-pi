import { nextAttachmentId, type ImageAttachment, type TextAttachment, type SessionViews, type SessionViewState } from "@/features/sessions/session-views.ts";
import { fileReference } from "../../../../../client/file-reference.ts";
import { decodeFileText, detectFileMedia, FILE_HEADER_SIZE } from "../../../../../harness/platform/media/file-content.ts";
import { convertHeicAttachment } from "./heic-attachment.ts";

interface NativeAttachment {
	head: File;
	read(): Promise<File>;
	resolvePath(): Promise<string>;
}

export async function prepareAttachments(inputs: File[] | AsyncIterable<NativeAttachment>, signal: AbortSignal) {
	const references: string[] = [];
	const images: ImageAttachment[] = [];
	const files: TextAttachment[] = [];
	for await (const source of inputs) {
		signal.throwIfAborted();
		const { head, read, resolvePath } = "head" in source ? source : { head: source, read: () => source, resolvePath: undefined };
		if (head.size === 0) continue;
		const header = new Uint8Array(await head.slice(0, FILE_HEADER_SIZE).arrayBuffer());
		const media = await detectFileMedia(header);
		signal.throwIfAborted();
		if (media.kind === "pdf" || media.kind === "binary") {
			if (!resolvePath) throw new Error(`${head.name}: 不支持二进制附件，请引用后端文件路径。`);
			references.push(await resolvePath());
			continue;
		}
		const file = await read();
		signal.throwIfAborted();
		if (media.kind === "heic") {
			const converted = await convertHeicAttachment(file, signal);
			if ("error" in converted) throw new Error(`${file.name}: ${converted.error}`);
			const data = await imageData(converted.blob, signal);
			images.push({ id: nextAttachmentId(), data, mimeType: "image/png", imageCount: converted.imageCount });
			continue;
		}
		if (media.kind === "image") {
			images.push({ id: nextAttachmentId(), data: await imageData(file, signal), mimeType: media.mime });
			continue;
		}

		let bytes = header;
		if (header.length < file.size) {
			bytes = new Uint8Array(await file.arrayBuffer());
			signal.throwIfAborted();
		}
		const text = await decodeFileText(bytes);
		if (text === undefined) {
			if (!resolvePath) throw new Error(`${file.name}: 不支持二进制附件或无法识别的文本编码，请引用后端文件路径。`);
			references.push(await resolvePath());
			continue;
		}
		files.push({ id: nextAttachmentId(), name: file.name, size: file.size, text });
	}
	return { images, files, references };
}

export function appendAttachments(views: SessionViews, view: SessionViewState, additions: Awaited<ReturnType<typeof prepareAttachments>>, text = "") {
	const references = additions.references.map(path => fileReference(path)).join("");
	views.update(view, draft => ({
		text: [draft.text, text, references].filter(Boolean).join("\n"),
		images: [...draft.images, ...additions.images],
		files: [...draft.files, ...additions.files],
	}));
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
