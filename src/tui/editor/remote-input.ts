import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { CustomEditor, type ExtensionUIContext, type InputEvent } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import type { ImageContent } from "@earendil-works/pi-ai";
import { readClipboardFilePaths, readClipboardText } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js";
import { readClipboardImage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard-image.js";
import { detectSupportedImageMimeType } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/mime.js";
import { processImage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/image-process.js";
import { escapeXml } from "../../harness/system-prompt/render.ts";
import { hasPathSeparator } from "../../harness/filesystem/kernel/access-policy.ts";
import { isNativeError } from "../../harness/filesystem/kernel/native-error.ts";
import { completeWorkspacePaths, type CompletionWorkspace } from "../../harness/filesystem/services/path-completion.ts";

const maxBytes = 32 * 1024 * 1024;
type Attachment = { text: string; image?: ImageContent; size: number };

async function attachment(name: string, bytes: Uint8Array, mime = detectSupportedImageMimeType(bytes)): Promise<Attachment> {
	let image: ImageContent | undefined;
	let content = "";
	if (mime) {
		const result = await processImage(bytes, mime, { autoResizeImages: false });
		if (!result.ok) throw new Error(result.message);
		image = { type: "image", data: result.data, mimeType: result.mimeType };
	} else content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	return { text: `<file name="${escapeXml(name)}">\n${content}\n</file>`, size: bytes.length, ...(image && { image }) };
}

async function readClipboardFile(path: string, remaining: number): Promise<Attachment> {
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.size > remaining) throw new Error("Expected regular clipboard files totaling at most 32 MiB");
		const bytes = Buffer.alloc(stat.size);
		for (let offset = 0; offset < bytes.length;) {
			const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
			if (!bytesRead) throw new Error("Clipboard file changed during paste");
			offset += bytesRead;
		}
		return await attachment(basename(path), bytes);
	} finally { await file.close(); }
}

/** SDK 继续补全斜杠命令。文件候选只来自用户正在输入的远端目录。 */
function remotePathCompletion(base: AutocompleteProvider, workspace: CompletionWorkspace, onError: (error: unknown) => void): AutocompleteProvider {
	return {
		getSuggestions: async (lines, row, col, options) => {
			const line = (lines[row] ?? "").slice(0, col);
			const prefix = /(?:^|[\s=([{])(@?"[^"]*|[^\s="([{]*)$/u.exec(line)?.[1] ?? "";
			const at = prefix.startsWith("@"), raw = prefix.replace(/^@?"?/u, "");
			if (!at && !options.force && line.trimStart().startsWith("/")) return line.includes("@") ? null : base.getSuggestions(lines, row, col, options);
			if (!at && !options.force && !hasPathSeparator(raw, workspace.paths) && !raw.startsWith(".") && (raw || !line)) return null;
			const entries = await completeWorkspacePaths(workspace, raw, path => !path.includes('"'), options.signal).catch(error => {
				const expected = (["not-found", "not-directory", "access-denied", "invalid-path", "aborted"] as const).some(code => isNativeError(error, code));
				if (!options.signal.aborted && !expected) onError(error);
				return [];
			});
			if (options.signal.aborted) return null;
			const items = entries.map(({ label, value }) => ({ label,
				value: (at ? "@" : "") + (/\s/u.test(value) || prefix.includes('"') ? `"${value}"` : value),
			}));
			return items.length ? { prefix, items } : null;
		},
		applyCompletion: base.applyCompletion.bind(base),
		...(base.shouldTriggerFileCompletion && { shouldTriggerFileCompletion: base.shouldTriggerFileCompletion.bind(base) }),
	};
}

/** 粘贴只暂存用户选入的内容。编辑器中的标记不是路径，提交时无需再访问宿主文件。 */
export function installRemoteInput(ui: Pick<ExtensionUIContext, "getEditorComponent" | "setEditorComponent" | "notify" | "addAutocompleteProvider">, workspace: CompletionWorkspace) {
	const pending = new Map<string, Attachment>();
	let active = true;
	let pastes = Promise.resolve();
	const previous = ui.getEditorComponent();
	async function paste(editor: CustomEditor) {
		if (!active) return;
		const paths = await readClipboardFilePaths();
		const image = paths ? null : await readClipboardImage();
		if (!active) return;
		if (!paths && !image) {
			const text = await readClipboardText();
			if (active && text) editor.insertTextAtCursor(text);
			return;
		}

		const text = editor.getText();
		if (text.trimStart().startsWith("!")) throw new Error("Use a remote file path in Bash mode");
		let remaining = maxBytes;
		for (const [key, item] of pending) {
			if (text.includes(key)) remaining -= item.size;
			else pending.delete(key);
		}
		const batch: Attachment[] = [];
		if (image) {
			if (image.bytes.length > remaining) throw new Error("Clipboard attachments exceed 32 MiB");
			batch.push(await attachment("clipboard-image", image.bytes, image.mimeType));
		} else if (paths) {
			for (const path of paths) {
				const item = await readClipboardFile(path, remaining);
				remaining -= item.size;
				batch.push(item);
			}
		}
		if (!active) return;
		const markers = batch.map(item => {
			const key = `[attachment:${randomUUID()}]`;
			pending.set(key, item);
			return key;
		});
		editor.insertTextAtCursor(markers.join(" "));
	}

	const factory: NonNullable<typeof previous> = (tui, theme, keys) => {
		const editor = previous?.(tui, theme, keys) ?? new CustomEditor(tui, theme, keys);
		if (editor instanceof CustomEditor) editor.onPasteImage = () => {
			pastes = pastes.then(() => paste(editor)).catch(e => { if (active) ui.notify(String(e), "error"); });
		};
		return editor;
	};
	ui.addAutocompleteProvider(base => remotePathCompletion(base, workspace, error => {
		if (active) ui.notify(`Remote path completion failed: ${String(error)}`, "error");
	}));
	ui.setEditorComponent(factory);
	return {
		input(event: InputEvent) {
			if (event.source !== "interactive") return;
			const images = [...event.images ?? []];
			const submitted = new Set<string>();
			const text = event.text.replace(/\[attachment:[a-f0-9-]{36}\]/gu, key => {
				const item = pending.get(key);
				if (!item) return key;
				submitted.add(key);
				if (item.image) images.push(item.image);
				return item.text;
			});
			if (!submitted.size) return;
			for (const key of submitted) pending.delete(key);
			return { action: "transform" as const, text, images };
		},
		dispose() {
			active = false;
			pending.clear();
			if (ui.getEditorComponent() === factory) ui.setEditorComponent(previous);
		},
	};
}
