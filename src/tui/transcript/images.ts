import { Image, getCapabilities, truncateToWidth } from "@earendil-works/pi-tui";
import type { MessageImage } from "../../protocol/messages.ts";
import { convertImageBytesToPng } from "../../harness/platform/media/image/convert.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { imagePreview } from "./image-preview.ts";

async function renderImage(ui: Workbench, { imageId, mimeType }: MessageImage, width: number) {
	let data = await ui.client.query({ query: "image", id: imageId }, ui.sessionId);
	const height = 14;
	if (getCapabilities().images !== "kitty") return imagePreview(Buffer.from(data, "base64"), width, height);
	if (mimeType !== "image/png") {
		const bytes = Buffer.from(data, "base64");
		const png = await convertImageBytesToPng(bytes);
		if (!png) return imagePreview(bytes, width, height);
		data = Buffer.from(png).toString("base64");
	}
	const image = new Image(data, "image/png", { fallbackColor: ui.theme.muted }, { maxWidthCells: width, maxHeightCells: height });
	return image.render(width + 2);
}

export class InlineImages {
	private cache = new WeakMap<MessageImage, { width: number; lines: readonly string[] }>();
	private pending = new Map<number, () => Promise<void>>();

	constructor(private ui: Workbench, private redraw: () => void) {}

	clear() {
		this.cache = new WeakMap();
		this.pending.clear();
	}

	beginLayout() { this.pending.clear(); }

	place(image: MessageImage, row: number, columns: number) {
		const width = Math.min(64, columns);
		const cached = this.cache.get(image);
		if (cached?.width === width) return cached.lines;
		const placeholder = (text: string): readonly string[] => [this.ui.theme.muted(truncateToWidth(text, width))];
		const item = { width, lines: placeholder("加载图片…") };
		this.pending.set(row, async () => {
			this.cache.set(image, item);
			const lines = await renderImage(this.ui, image, width).catch(() => null);
			if (this.cache.get(image) !== item) return;
			item.lines = lines ?? placeholder("[无法显示图片]");
			this.redraw();
		});
		return item.lines;
	}

	// 先让 ScrollView 确定可见范围，再读取图片，避免一次解码整个历史。
	loadVisible(top: number, height: number) {
		for (const [row, load] of this.pending) {
			if (row < top || row >= top + height) continue;
			this.pending.delete(row);
			void load();
		}
	}
}
