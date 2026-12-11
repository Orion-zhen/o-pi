import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component, visibleWidth } from "@earendil-works/pi-tui";
import { countTextTokensSync, type TokenCounterScope } from "../../../harness/token-counter/count.ts";
import { borderedPanelContentWidth, renderBorderedPanel, ScrollPosition } from "../../components/scroll-viewer.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export class SystemPromptViewer implements Component {
	private readonly lines: string[];
	private readonly title: string;
	private readonly scroll = new ScrollPosition();
	private cached: { width: number; lines: string[] } | undefined;

	constructor(content: string, private readonly theme: Theme, private readonly getRows: () => number,
		private readonly done: () => void, tokenScope: TokenCounterScope) {
		const text = content.replace(/\r\n?/g, "\n");
		this.lines = text.split("\n");
		const { tokens } = countTextTokensSync(text, tokenScope);
		this.title = `System prompt (${text.length} chars, ~${tokens} tokens, ${this.lines.length} lines)`;
	}

	handleInput(data: string): void {
		this.scroll.handleInput(data, this.bodyHeight(), this.done);
	}

	render(width: number): string[] {
		const innerWidth = borderedPanelContentWidth(width);
		const framed = innerWidth >= 0;
		const bodyWidth = framed ? innerWidth : width;
		if (this.cached?.width !== bodyWidth) this.cached = { width: bodyWidth, lines: this.formatBody(bodyWidth) };
		const body = this.cached.lines;
		const height = this.bodyHeight();
		this.scroll.clamp(body.length, height);
		const top = this.scroll.top;
		const visible = body.slice(top, top + height);
		const position = body.length > height ? ` ${top + 1}-${top + visible.length}/${body.length}` : "";
		while (visible.length < height) visible.push("");
		const lines = [
			this.theme.fg("accent", this.theme.bold(this.title)) + this.theme.fg("dim", position),
			this.theme.fg("dim", "Read-only view. Up/Down/Page/Home/End scroll, Esc/q/Enter closes."),
			"", ...visible,
		];
		return framed ? renderBorderedPanel(lines, width, this.theme) : lines.map(line => truncateToWidth(line, width, "", true));
	}

	invalidate(): void { this.cached = undefined; }

	private bodyHeight(): number {
		return Math.max(1, Math.floor(this.getRows() * 0.75) - 5);
	}

	private formatBody(width: number): string[] {
		const numberWidth = String(this.lines.length).length;
		const textWidth = Math.max(1, width - numberWidth - 3);
		return this.lines.flatMap((line, index) => wrapByColumns(line, textWidth).map((part, i) => {
			const number = i === 0 ? String(index + 1) : "";
			return this.theme.fg("dim", `${number.padStart(numberWidth)} | `) + part;
		}));
	}
}

function wrapByColumns(text: string, width: number): string[] {
	if (visibleWidth(text) <= width) return [text || " "];
	const lines: string[] = [];
	let current = "";
	let currentWidth = 0;
	for (const { segment } of graphemes.segment(text)) {
		const size = visibleWidth(segment);
		if (current && currentWidth + size > width) {
			lines.push(current);
			current = "";
			currentWidth = 0;
		}
		if (size > width) continue;
		current += segment;
		currentWidth += size;
	}
	if (current) lines.push(current);
	return lines.length ? lines : [" "];
}
