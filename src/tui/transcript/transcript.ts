import { ScrollView } from "@earendil-works/pi-tui";
import { idleTranscript, type TranscriptItem } from "../../client/chat/items.ts";
import { locateTranscript } from "../../client/chat/locate.ts";
import { prepareTranscript, type TranscriptRow } from "../../client/chat/replies.ts";
import { line } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { toolOutputText } from "./content.ts";
import { InlineImages } from "./images.ts";
import { MessageLayout } from "./layout.ts";
import { toolCard } from "./tool-card.ts";

interface Projection {
	history: NonNullable<Workbench["history"]>;
	project: ReturnType<typeof prepareTranscript>;
	rows: TranscriptRow[];
}

export class Transcript extends ScrollView {
	private readonly images: InlineImages;
	private anchor: number | undefined;
	private expandedThinking = new Set<string>();
	private revealedThinking = new Set<string>();
	private toolsExpanded = false;
	private toolOverrides = new Set<string>();
	private thinkingVisible = true;
	private clicks: { from: number; to: number; run: () => void }[] = [];
	private blocks: MessageLayout["blocks"] = new Map();
	private cards = new Map<string, ReturnType<typeof toolCard>>();
	private projection: Projection | undefined;
	private cache: Pick<Workbench, "history" | "notices"> & { width: number; lines: string[] } | undefined;

	constructor(private ui: Workbench) {
		const { theme } = ui;
		super({
			render: width => this.renderRows(width),
			invalidate: () => {
				this.cache = undefined;
				this.blocks.clear();
				this.cards.clear();
				this.images.clear();
				this.clicks.length = 0;
			},
			handleMouse: ({ type, button, y }) => {
				if (type !== "click" || button !== "left") return;
				const hit = this.clicks.find(({ from, to }) => y >= from && y < to);
				if (!hit) return;
				hit.run();
				return { handled: true };
			},
		}, { primary: true, follow: "end", scrollbar: "auto", scrollbarTrackStyle: theme.rule, scrollbarThumbStyle: theme.muted });
		this.images = new InlineImages(ui, () => {
			this.cache = undefined;
			ui.requestRender();
		});
	}

	override updateLayout(height: number, viewport: number, render: () => void) {
		super.updateLayout(height, viewport, render);
		if (this.anchor !== undefined && this.scrollTop > this.anchor) this.scrollTo(this.anchor);
		this.anchor = undefined;
		this.images.loadVisible(this.scrollTop, this.viewportHeight);
	}

	reset() {
		this.anchor = undefined;
		this.projection = undefined;
		this.expandedThinking.clear();
		this.revealedThinking.clear();
		this.toolOverrides.clear();
		this.invalidate();
	}

	toggleTools() {
		this.toolsExpanded = !this.toolsExpanded;
		this.toolOverrides.clear();
		this.cache = undefined;
		return this.toolsExpanded;
	}

	toggleThinking() {
		this.thinkingVisible = !this.thinkingVisible;
		this.revealedThinking.clear();
		this.cache = undefined;
		return this.thinkingVisible;
	}

	private rows() {
		const { history, snapshot } = this.ui;
		if (!history) return [];
		const previous = this.projection;
		if (previous?.history === history) return previous.rows;
		let project: Projection["project"];
		if (previous && previous.history.entries === history.entries
			&& previous.history.contextEntryIds === history.contextEntryIds && previous.history.leafId === history.leafId) {
			project = previous.project;
		} else {
			const { messages, prunedToolCallIds } = locateTranscript(history, undefined);
			// 终端不展示回复的模型名，无需索引模型目录或随目录刷新重建历史。
			project = prepareTranscript(messages, [], prunedToolCallIds);
		}
		const rows = project(snapshot ?? idleTranscript);
		this.projection = { history, project, rows };
		return rows;
	}

	private renderRows(width: number) {
		const { ui, cache, cards: previousCards, clicks, images } = this;
		const { history, snapshot, notices, theme } = ui;
		if (cache?.width === width && cache.history === history && cache.notices === notices) return cache.lines;
		const { thinkingVisible, expandedThinking, revealedThinking, toolsExpanded, toolOverrides } = this;
		const { accent, muted, danger, warning } = theme;
		clicks.length = 0;
		images.beginLayout();
		if (width < 2) {
			this.cache = undefined;
			return [];
		}
		const layout = new MessageLayout(theme, width, images, this.blocks);
		const { lines } = layout;
		this.cache = { width, history, notices, lines };
		this.blocks = layout.blocks;
		this.cards = new Map();
		// 先登记按钮，再登记所在卡片，点击时优先命中按钮。
		function button(row: number, run: () => void) {
			clicks.push({ from: row, to: row + 1, run });
		}
		// Ctrl+O 修改全局展开状态，单击只覆盖当前项。
		const toolOpen = (key: string) => toolOverrides.has(key) !== toolsExpanded;
		const fold = (key: string, from: number, open: boolean, overrides = toolOverrides) => {
			clicks.push({ from, to: lines.length, run: () => {
				this.cache = undefined;
				if (!overrides.delete(key)) overrides.add(key);
				// 展开时保持标题位置，靠近视口底部时只滚动到能读到开头。
				if (!open) this.anchor = Math.max(this.scrollTop, from + Math.min(5, this.viewportHeight) - this.viewportHeight);
			} });
		};
		const drawItem = (part: TranscriptItem) => {
			const { key } = part;
			const from = lines.length;
			switch (part.kind) {
				case "message": {
					const open = toolOpen(key);
					if (layout.message(key, part.message, open)) fold(key, from, open);
					return;
				}
				case "text": return layout.text(key, part.text.trim());
				case "error": return layout.text(key, part.text, danger);
				case "thinking": {
					const overrides = thinkingVisible ? expandedThinking : revealedThinking;
					const open = overrides.has(key);
					if (layout.thinking(part, thinkingVisible, open)) fold(key, from, open, overrides);
					return;
				}
				case "tool": {
					const card = toolCard(theme, part, width, toolOpen(key), previousCards.get(key));
					this.cards.set(key, card);
					layout.append(card.lines);
					if (card.fullOutput) {
						const { row, id } = card.fullOutput;
						button(from + row, () => showToolOutput(ui, id));
					}
					fold(key, from, card.open);
					for (const value of card.images) {
						layout.gap();
						layout.image(value);
					}
				}
			}
		};
		const pending = notices.toSorted((a, b) => a.anchor - b.anchor).values();
		let notice = pending.next().value;
		function showNotices(until: number) {
			while (notice && notice.anchor <= until) {
				const { id, text, type } = notice;
				layout.gap();
				layout.text(id, text, type === "error" ? danger : type === "warning" ? warning : muted);
				notice = pending.next().value;
			}
		}
		if (history && "connectionError" in history) layout.text("offline", history.connectionError, danger);
		for (const row of this.rows()) {
			if (row.kind === "message") {
				showNotices(row.messageIndex);
				layout.gap();
				drawItem(row);
				continue;
			}
			showNotices(row.messageIndices.at(-1) ?? -1);
			for (const [index, part] of row.items.entries()) {
				layout.gap();
				if (thinkingVisible && part.kind === "text" && row.items[index - 1]?.kind === "thinking") layout.gap();
				drawItem(part);
			}
			if (!row.error && row.state !== "stopped" && row.state !== "failed") continue;
			layout.gap();
			if (row.error) layout.text(row.key, row.error, danger);
			else layout.heading(row.state === "stopped" ? muted("已停止") : danger("回复失败"));
		}
		showNotices(Infinity);
		if (snapshot) {
			if (snapshot.bashCommand !== null) {
				layout.gap();
				const from = lines.length;
				const open = toolOpen("bash");
				layout.shell("bash", { command: snapshot.bashCommand, output: snapshot.bashOutput }, open);
				fold("bash", from, open);
			}
			const { steering, followUp } = snapshot.queue;
			if (steering.length || followUp.length) {
				layout.gap();
				for (const { text } of steering) layout.heading(accent("引导") + muted("  " + line(text)));
				for (const { text } of followUp) layout.heading(accent("跟进") + muted("  " + line(text)));
				button(lines.length, () => ui.activate("restore"));
				layout.heading(muted("↳ ") + theme.key("Alt+↑", "取回编辑"));
			}
		}
		if (lines.length) layout.gap();
		return lines;
	}
}

function showToolOutput(ui: Workbench, id: string) {
	const { sessionId } = ui;
	void ui.client.query({ query: "toolOutput", id }, sessionId).then(result => {
		if (ui.sessionId === sessionId) ui.popups.show({ kind: "text", title: "工具输出", text: toolOutputText(result) });
	}).catch(ui.error);
}
