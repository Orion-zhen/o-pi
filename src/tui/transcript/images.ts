import { Image, getCapabilities, truncateToWidth } from "@earendil-works/pi-tui";
import type { MessageImage } from "../../protocol/messages.ts";
import { convertImageBytesToPng } from "../../harness/platform/media/image/convert.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { imagePreview } from "./image-preview.ts";

async function renderImage(ui: Workbench, { imageId, mimeType }: MessageImage, width: number) {
	let data = await ui.query({ query: "image", id: imageId });
	const height = 14;
	if (getCapabilities().images !== "kitty") return imagePreview(Buffer.from(data, "base64"), width, height);
	if (mimeType !== "image/png") {
		const png = await convertImageBytesToPng(Buffer.from(data, "base64"));
		if (!png) return null;
		data = Buffer.from(png).toString("base64");
	}
	const image = new Image(data, "image/png", { fallbackColor: ui.theme.muted }, { maxWidthCells: width, maxHeightCells: height });
	return image.render(width + 2);
}

interface CachedImage {
	width: number;
	lines?: readonly string[];
}

export class InlineImages {
	private cache = new WeakMap<MessageImage, CachedImage>();
	private pending = new Map<number, { image: MessageImage; width: number }>();

	constructor(private ui: Workbench, private redraw: () => void) {}

	clear() {
		this.cache = new WeakMap();
		this.pending.clear();
	}

	beginLayout() { this.pending.clear(); }

	place(image: MessageImage, row: number, columns: number) {
		const width = Math.min(64, columns);
		const cached = this.cache.get(image);
		if (cached?.width !== width) this.pending.set(row, { image, width });
		else if (cached.lines) return cached.lines;
		return [this.ui.theme.muted(truncateToWidth("加载图片…", width))];
	}

	// 先让 ScrollView 确定可见范围，再读取图片，避免一次解码整个历史。
	loadVisible(top: number, height: number) {
		for (let row = top; row < top + height && this.pending.size; row++) {
			const item = this.pending.get(row);
			if (!item) continue;
			this.pending.delete(row);
			void this.load(item.image, item.width);
		}
	}

	private async load(image: MessageImage, width: number) {
		const item: CachedImage = { width };
		this.cache.set(image, item);
		const lines = await renderImage(this.ui, image, width).catch(() => null);
		if (this.cache.get(image) !== item) return;
		item.lines = lines ?? [this.ui.theme.muted(truncateToWidth("[无法显示图片]", width))];
		this.redraw();
	}
}
