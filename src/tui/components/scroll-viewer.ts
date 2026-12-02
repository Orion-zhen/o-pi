import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, type OverlayOptions, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const BORDER_ROWS = 2;
const HORIZONTAL_FRAME_WIDTH = 4;

export function borderedPanelContentWidth(width: number): number {
	return width - HORIZONTAL_FRAME_WIDTH;
}

/** 使用 TUI 通用圆角边框渲染面板。 */
export function renderBorderedPanel(
	lines: readonly string[],
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	const innerWidth = width - 2;
	const contentWidth = borderedPanelContentWidth(width);
	const border = (text: string) => theme.fg("border", text);
	const row = (line: string) => `${border("│")} ${truncateToWidth(line, contentWidth, "", true)} ${border("│")}`;
	return [border(`╭${"─".repeat(innerWidth)}╮`), ...lines.map(row), border(`╰${"─".repeat(innerWidth)}╯`)];
}

/** 只读查看器共享滚动位置和键盘操作，布局由调用方保留。 */
export class ScrollPosition {
	top = 0;

	handleInput(data: string, pageSize: number, done: () => void): void {
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter) || matchesKey(data, "q")) done();
		else if (matchesKey(data, Key.up)) this.top = Math.max(0, this.top - 1);
		else if (matchesKey(data, Key.down)) this.top++;
		else if (matchesKey(data, Key.pageUp)) this.top = Math.max(0, this.top - pageSize);
		else if (matchesKey(data, Key.pageDown)) this.top += pageSize;
		else if (matchesKey(data, Key.home)) this.top = 0;
		else if (matchesKey(data, Key.end)) this.top = Number.MAX_SAFE_INTEGER;
	}

	clamp(totalLines: number, bodyHeight: number): void {
		this.top = Math.min(this.top, Math.max(0, totalLines - bodyHeight));
	}
}

interface ScrollViewerLayout {
	bodyRowsRatio: number;
	fillBody: boolean;
	overlayOptions: OverlayOptions;
}

export function openScrollViewer(
	ui: Pick<ExtensionUIContext, "custom">,
	layout: ScrollViewerLayout,
	renderLines: (width: number, theme: Theme) => string[],
): Promise<void> {
	return ui.custom<void>((tui, theme, _keys, done) => {
		const scroll = new ScrollPosition();
		let cached: { width: number; lines: string[] } | undefined;
		const bodyHeight = () => Math.max(1, Math.floor(tui.terminal.rows * layout.bodyRowsRatio) - BORDER_ROWS);
		return {
			handleInput: data => scroll.handleInput(data, bodyHeight(), done),
			invalidate() { cached = undefined; },
			render(width) {
				const framed = width >= HORIZONTAL_FRAME_WIDTH;
				const contentWidth = Math.max(1, framed ? borderedPanelContentWidth(width) : width);
				if (cached?.width !== contentWidth) {
					const lines = renderLines(contentWidth, theme).flatMap(line => wrapTextWithAnsi(line, contentWidth));
					cached = { width: contentWidth, lines };
				}
				const { lines } = cached;
				const height = bodyHeight();
				scroll.clamp(lines.length, height);
				const visible = lines.slice(scroll.top, scroll.top + height);
				if (layout.fillBody) {
					while (visible.length < height) visible.push("");
				}
				const body = visible.map((line, index) => index === 0 ? theme.fg("accent", line) : line);
				return framed ? renderBorderedPanel(body, width, theme) : body.map(line => truncateToWidth(line, width, ""));
			},
		};
	}, { overlay: true, overlayOptions: layout.overlayOptions });
}
