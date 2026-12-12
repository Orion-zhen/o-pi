import { Markdown, ScrollView, Text, styleText, truncateToWidth, visibleWidth, type MarkdownTheme } from "@earendil-works/pi-tui";
import { idleTranscript, type TranscriptItem } from "../../harness/runtime/presentation/transcript/transcript-items.ts";
import { locateTranscript } from "../../harness/runtime/presentation/transcript/transcript-location.ts";
import { transcriptReplies } from "../../harness/runtime/presentation/transcript/transcript-replies.ts";
import { skillMarkdown } from "../../harness/runtime/presentation/messages/skill-facts.ts";
import type { MessageContent, MessageImage, StandaloneMessage } from "../../harness/runtime/presentation/messages/types.ts";
import { bold, line, plain, type Theme } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { inlineContent, toolOutputText } from "./content.ts";
import { highlightCode } from "./highlight.ts";
import { InlineImages } from "./images.ts";
import { toolCard } from "./tool-card.ts";

function markdownTheme(theme: Theme): MarkdownTheme {
	const { accent, muted, rule, teal } = theme;
	return {
		heading: accent, link: accent, linkUrl: muted, code: teal, codeBlock: text => text, codeBlockBorder: muted,
		quote: muted, quoteBorder: rule, hr: rule, listBullet: accent, bold,
		highlightCode: (code, lang) => highlightCode(theme, code, lang),
		italic: text => styleText(text, { italic: true }, "256color"),
		strikethrough: text => styleText(text, { strikethrough: true }, "256color"),
		underline: text => styleText(text, { underline: true }, "256color"),
	};
}

type Tone = (text: string) => string;
type TextStyle = Tone | "thinking" | "prompt" | "custom";

function rows({ history, snapshot }: Workbench) {
	if (!history) return [];
	const { messages, prunedToolCallIds } = locateTranscript(history, undefined);
	return transcriptReplies({ ...(snapshot ?? idleTranscript), messages }, prunedToolCallIds);
}

export class Transcript extends ScrollView {
	private readonly images: InlineImages;
	private readonly markdown: MarkdownTheme;
	private anchor: number | undefined;
	private expandedThinking = new Set<string>();
	private revealedThinking = new Set<string>();
	private toolsExpanded = false;
	private toolOverrides = new Set<string>();
	private thinkingVisible = true;
	private clicks: { from: number; to: number; run: () => void }[] = [];
	private blocks = new Map<string, { padding: number; text: string; tone: TextStyle | undefined; component: Text | Markdown }>();
	private cards = new Map<string, ReturnType<typeof toolCard>>();
	private cache: Pick<Workbench, "history" | "notices"> & { width: number; lines: string[] } | undefined;

	constructor(private ui: Workbench) {
		const { theme } = ui;
		super({
			render: width => this.renderRows(width),
			invalidate: () => {
				this.cache = undefined;
				this.blocks.clear();
				this.cards.clear();
			},
			handleMouse: ({ type, button, y }) => {
				if (type !== "click" || button !== "left") return;
				const hit = this.clicks.findLast(({ from, to }) => y >= from && y < to);
				if (!hit) return;
				this.cache = undefined;
				hit.run();
				return { handled: true };
			},
		}, { primary: true, follow: "end", scrollbar: "auto", scrollbarTrackStyle: theme.rule, scrollbarThumbStyle: theme.muted });
		this.markdown = markdownTheme(theme);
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
		this.clicks.length = 0;
		this.expandedThinking.clear();
		this.revealedThinking.clear();
		this.toolOverrides.clear();
		this.images.clear();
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

	// 只缓存本帧用到的块，流式追加时复用上一帧的 Markdown 解析和高亮结果。
	private textRenderer(width: number, padding: number) {
		const { blocks: previous, markdown, ui: { theme } } = this;
		this.blocks = new Map();
		const styles = { thinking: { color: theme.muted, italic: true }, prompt: { bgColor: theme.prompt }, custom: { bgColor: theme.custom } };
		return (key: string, text: string, tone?: TextStyle) => {
			let block = previous.get(key);
			if (!block || block.tone !== tone || block.padding !== padding) {
				const component = typeof tone === "function" ? new Text("", padding, 0)
					: new Markdown("", padding, 0, markdown, tone && styles[tone],
						tone === "prompt" ? { preserveOrderedListMarkers: true, preserveBackslashEscapes: true } : undefined);
				block = { padding, text: "", tone, component };
			}
			if (text !== block.text) {
				block.text = text;
				block.component.setText(typeof tone === "function" ? tone(plain(text)) : plain(text));
			}
			this.blocks.set(key, block);
			return block.component.render(width);
		};
	}

	private renderRows(width: number) {
		const { ui, cache, cards: previousCards, clicks, images } = this;
		const { history, snapshot, notices, theme } = ui;
		if (cache?.width === width && cache.history === history && cache.notices === notices) return cache.lines;
		const { thinkingVisible, expandedThinking, revealedThinking, toolsExpanded, toolOverrides } = this;
		const { accent, muted, danger, violet, warning } = theme;
		const lines: string[] = [];
		this.cache = { width, history, notices, lines };
		clicks.length = 0;
		images.beginLayout();
		if (width < 2) return lines;
		const padding = width >= 8 ? 2 : 0;
		const margin = " ".repeat(padding);
		const inner = width - 2 * padding;
		const blank = " ".repeat(width);
		const textRows = this.textRenderer(width, padding);
		this.cards = new Map();
		const gap = () => lines.push("");
		function heading(text: string, fill?: Tone) {
			const row = margin + truncateToWidth(text, inner, "…", Boolean(fill)) + margin;
			lines.push(fill ? fill(row) : row);
		}
		// 整块响应点击。Ctrl+O 修改全局展开状态，单击只覆盖当前项。
		const fold = <T>(key: string, draw: (open: boolean) => T, independent?: Set<string>) => {
			const overrides = independent ?? toolOverrides;
			const open = independent ? independent.has(key) : toolOverrides.has(key) !== toolsExpanded;
			const from = lines.length;
			const result = draw(open);
			clicks.push({ from, to: lines.length, run: () => {
				if (!overrides.delete(key)) overrides.add(key);
				// 展开时保持标题位置，靠近视口底部时只滚动到能读到开头。
				if (!open) this.anchor = Math.max(this.scrollTop, from + Math.min(5, this.viewportHeight) - this.viewportHeight);
			} });
			return result;
		};
		function append(rows: readonly string[]) {
			for (const row of rows) lines.push(row);
		}
		function image(value: MessageImage, fill?: Tone) {
			for (const row of images.place(value, lines.length, inner)) {
				lines.push(fill ? fill(margin + row + " ".repeat(width - padding - visibleWidth(row))) : margin + row);
			}
		}
		function content(key: string, value: MessageContent, tone: "prompt" | "custom") {
			for (const [index, part] of inlineContent(value).entries()) {
				if (typeof part === "string") append(textRows(key + ":" + index, part, tone));
				else image(part, theme[tone]);
			}
		}
		function shell(key: string, command: string, output: string, result?: Extract<StandaloneMessage, { role: "bashExecution" }>) {
			const tone = result?.excludeFromContext ? muted : theme.editor.shell;
			const border = tone("─".repeat(width));
			const rows = textRows(key, output.trimEnd(), muted);
			fold(key, open => {
				lines.push(border);
				if (open) append(textRows(key + ":command", "$ " + command, tone));
				else heading(tone(bold("$ " + line(command))));
				if (result?.excludeFromContext) heading(muted("不计入上下文"));
				if (rows.length) {
					gap();
					append(open ? rows : rows.slice(-20));
					if (rows.length > 20) heading(muted(open ? "Ctrl+O 收起" : `… 另有 ${rows.length - 20} 行，Ctrl+O 展开`));
				}
				if (!result) heading(muted("执行中  ·  Esc 停止"));
				else if (result.cancelled) heading(warning("已停止"));
				else if (result.exitCode) heading(danger(`退出码 ${result.exitCode}`));
				if (result?.truncated) {
					const note = "输出已截断 " + (result.fullOutputPath ?? result.fullOutputError ?? "");
					if (open) append(textRows(key + ":truncated", note, warning));
					else heading(warning(line(note)));
				}
				lines.push(border);
			});
		}
		function message(key: string, item: StandaloneMessage) {
			if (item.role === "bashExecution") return shell(key, item.command, item.output, item);
			if (item.role === "user") {
				const pad = theme.prompt(blank);
				// pi-tui 以行首 OSC 133 标记为 Ctrl+↑/↓ 定位提问。
				lines.push("\x1b]133;A\x07" + pad);
				content(key, item.content, "prompt");
				lines.push("\x1b]133;B\x07\x1b]133;C\x07" + pad);
				return;
			}
			const pad = theme.custom(blank);
			const label = (name: string) => violet(bold(`[${name}]`));
			function custom(title: string, body?: MessageContent) {
				lines.push(pad);
				heading(title + (body === undefined ? muted("  (Ctrl+O 展开)") : ""), theme.custom);
				if (body !== undefined) {
					lines.push(pad);
					content(key, body, "custom");
				}
				lines.push(pad);
			}
			if (item.role === "custom") {
				if (item.view === "raw") return custom(label(line(item.customType)), item.content);
				const title = label("skill") + " " + line(item.details.name);
				return fold(key, open => custom(title, open ? skillMarkdown(item.content, item.details) : undefined));
			}
			const title = item.role === "branchSummary" ? label("分支摘要")
				: label("压缩摘要") + muted(`  压缩前 ${item.tokensBefore.toLocaleString()} tokens`);
			fold(key, open => custom(title, open ? item.summary : undefined));
		}
		const drawItem = (part: TranscriptItem) => {
			const { key } = part;
			switch (part.kind) {
				case "message": return message(key, part.message);
				case "text": return append(textRows(key, part.text.trim()));
				case "error": return append(textRows(key, part.text, danger));
				case "thinking": {
					if (!thinkingVisible) return fold(key, open => {
						if (open) append(textRows(key, part.text.trim(), "thinking"));
						heading(muted(open ? "收起思考" : part.active ? "› 正在思考…" : "› 展开思考"));
					}, revealedThinking);
					const rows = textRows(key, part.text.trim(), "thinking");
					if (rows.length <= 3) return append(rows);
					return fold(key, open => {
						append(open ? rows : part.active ? rows.slice(-3) : rows.slice(0, 3));
						heading(muted(open ? "收起思考" : `… 展开思考  ·  ${rows.length} 行`));
					}, expandedThinking);
				}
				case "tool": {
					const card = fold(key, open => {
						const value = toolCard(theme, part, width, open, previousCards.get(key));
						append(value.lines);
						return value;
					});
					this.cards.set(key, card);
					if (!card.open) return;
					const fullId = part.tool.output?.fullId;
					if (fullId) clicks.push({ from: lines.length - 2, to: lines.length - 1, run: () => showToolOutput(ui, fullId) });
					for (const value of card.images) {
						gap();
						image(value);
					}
				}
			}
		};
		const pending = notices.toSorted((a, b) => a.anchor - b.anchor).values();
		let notice = pending.next().value;
		function showNotices(until: number) {
			while (notice && notice.anchor <= until) {
				const { id, text, type } = notice;
				gap();
				append(textRows(id, text, type === "error" ? danger : type === "warning" ? warning : muted));
				notice = pending.next().value;
			}
		}
		if (history && "connectionError" in history) append(textRows("offline", history.connectionError, danger));
		for (const row of rows(ui)) {
			showNotices(row.kind === "message" ? row.messageIndex : row.messageIndices.at(-1) ?? -1);
			const parts = row.kind === "message" ? [row] : row.items;
			for (const [index, part] of parts.entries()) {
				gap();
				if (thinkingVisible && part.kind === "text" && parts[index - 1]?.kind === "thinking") gap();
				drawItem(part);
			}
			if (row.kind === "message" || !row.error && row.state !== "stopped" && row.state !== "failed") continue;
			gap();
			if (row.error) append(textRows(row.key, row.error, danger));
			else heading(row.state === "stopped" ? muted("已停止") : danger("回复失败"));
		}
		showNotices(Infinity);
		if (snapshot) {
			if (snapshot.bashCommand !== null) {
				gap();
				shell("bash", snapshot.bashCommand, snapshot.bashOutput);
			}
			const { steering, followUp } = snapshot.queue;
			if (steering.length || followUp.length) {
				gap();
				for (const { text } of steering) heading(accent("引导") + muted("  " + line(text)));
				for (const { text } of followUp) heading(accent("跟进") + muted("  " + line(text)));
				clicks.push({ from: lines.length, to: lines.length + 1, run: () => ui.activate("restore") });
				heading(muted("↳ ") + theme.key("Alt+↑", "取回编辑"));
			}
		}
		if (lines.length) gap();
		return lines;
	}
}

function showToolOutput(ui: Workbench, id: string) {
	const { sessionId } = ui;
	void ui.client.query({ query: "toolOutput", id }, sessionId).then(result => {
		if (ui.sessionId === sessionId) ui.popups.show({ title: "工具输出", text: toolOutputText(result) });
	}).catch(ui.error);
}
