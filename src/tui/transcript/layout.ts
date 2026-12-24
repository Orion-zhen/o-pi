import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { Markdown, Text, getCapabilities, styleText, truncateToWidth, visibleWidth, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { TranscriptItem } from "../../client/chat/items.ts";
import { skillMarkdown } from "../../client/chat/skill-message.ts";
import { resolvePath } from "../../harness/platform/storage/agent-paths.ts";
import { isRemoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import type { MessageContent, MessageImage, StandaloneMessage } from "../../protocol/messages.ts";
import { bold, line, plain, type Theme } from "../ui/theme.ts";
import { messageParts } from "./content.ts";
import { highlightCode } from "./highlight.ts";
import type { InlineImages } from "./images.ts";

// 改自 Pi v1.11.0 coding-agent/src/utils/paths.ts 的 resolveLinkUrl，© 2026 Earendil Inc. (MIT)。
function resolveLinkUrl(href: string, cwd: string) {
	if (/^(https?|mailto|file):/i.test(href)) return href;
	const path = href.replace(/(:\d+(:\d+)?|#L\d+(-L?\d+)?)$/, "");
	if (!path || /^(?:[?#]|\/\/|\\\\)/.test(path)) return;
	if (!isAbsolute(path) && /^[a-z][a-z\d+.-]*:/i.test(path)) return;
	const absolute = resolvePath(path, cwd);
	return existsSync(absolute) ? pathToFileURL(absolute).href : undefined;
}

function markdownTheme(theme: Theme, cwd: string | undefined): MarkdownTheme {
	const { accent, muted, rule, teal } = theme;
	const markdown: MarkdownTheme = {
		heading: accent, link: accent, linkUrl: muted, code: teal, codeBlock: text => text, codeBlockBorder: muted,
		quote: muted, quoteBorder: rule, hr: rule, listBullet: accent, bold,
		highlightCode: (code, lang) => highlightCode(theme, code, lang),
		italic: text => styleText(text, { italic: true }, "256color"),
		strikethrough: text => styleText(text, { strikethrough: true }, "256color"),
		underline: text => styleText(text, { underline: true }, "256color"),
	};
	if (getCapabilities().hyperlinks && cwd && !isRemoteLocation(cwd)) {
		markdown.resolveLink = href => resolveLinkUrl(href, cwd);
	}
	return markdown;
}

export function transcriptPadding(width: number) {
	return width >= 8 ? 2 : 0;
}

type Tone = (text: string) => string;
type TextStyle = Tone | "thinking" | "prompt" | "custom";

type Command = Extract<StandaloneMessage, { role: "bashExecution" }> | { command: string; output: string };
type Block = { padding: number; text: string; tone: TextStyle | undefined; component: Text | Markdown };

/** 一次排版只接收上一帧的文本块。折叠、滚动和点击由视口处理。 */
export class MessageLayout {
	readonly lines: string[] = [];
	readonly blocks = new Map<string, Block>();
	private readonly padding: number;
	private readonly inner: number;
	private readonly margin: string;
	private readonly markdown: MarkdownTheme;

	constructor(
		private theme: Theme, private width: number, private images: InlineImages,
		private previous: Map<string, Block>, cwd: string | undefined,
	) {
		this.padding = transcriptPadding(width);
		this.inner = width - 2 * this.padding;
		this.margin = " ".repeat(this.padding);
		this.markdown = markdownTheme(theme, cwd);
	}

	gap() { this.lines.push(""); }

	append(rows: readonly string[]) {
		for (const row of rows) this.lines.push(row);
	}

	heading(text: string, fill?: Tone) {
		const row = this.margin + truncateToWidth(text, this.inner, "…", Boolean(fill)) + this.margin;
		this.lines.push(fill ? fill(row) : row);
	}

	text(key: string, text: string, tone?: TextStyle) {
		this.append(this.wrap(key, text, tone));
	}

	private wrap(key: string, text: string, tone?: TextStyle) {
		const { padding, theme, markdown } = this;
		let block = this.previous.get(key);
		if (!block || block.tone !== tone || block.padding !== padding) {
			const styles = { thinking: { color: theme.muted, italic: true }, prompt: { bgColor: theme.prompt }, custom: { bgColor: theme.custom } };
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
		return block.component.render(this.width);
	}

	image(value: MessageImage, fill?: Tone) {
		const { images, lines, margin, inner } = this;
		for (const row of images.place(value, lines.length, inner)) {
			lines.push(fill ? fill(margin + row + " ".repeat(this.width - this.padding - visibleWidth(row))) : margin + row);
		}
	}

	private content(key: string, value: MessageContent, tone: "prompt" | "custom") {
		for (const [index, part] of messageParts(value).entries()) {
			if (typeof part === "string") this.text(key + ":" + index, part, tone);
			else this.image(part, this.theme[tone]);
		}
	}

	shell(key: string, run: Command, open: boolean) {
		const { theme, lines, width } = this;
		const { warning, muted, danger } = theme;
		const result = "role" in run ? run : undefined;
		const tone = result?.excludeFromContext ? muted : theme.editor.shell;
		const border = tone("─".repeat(width));
		const rows = this.wrap(key, run.output.trimEnd(), muted);
		lines.push(border);
		if (open) this.text(key + ":command", "$ " + run.command, tone);
		else this.heading(tone(bold("$ " + line(run.command))));
		if (result?.excludeFromContext) this.heading(muted("不计入上下文"));
		if (rows.length) {
			this.gap();
			this.append(open ? rows : rows.slice(-20));
			if (rows.length > 20) this.heading(muted(open ? "Ctrl+O 收起" : `… 另有 ${rows.length - 20} 行，Ctrl+O 展开`));
		}
		if (!result) this.heading(muted("执行中  ·  Esc 停止"));
		else if (result.cancelled) this.heading(warning("已停止"));
		else if (result.exitCode) this.heading(danger(`退出码 ${result.exitCode}`));
		if (result?.truncated) {
			const note = "输出已截断 " + (result.fullOutputPath ?? result.fullOutputError ?? "");
			if (open) this.text(key + ":truncated", note, warning);
			else this.heading(warning(line(note)));
		}
		lines.push(border);
	}

	// 返回当前块是否可以单独展开或收起。
	message(key: string, item: StandaloneMessage, open: boolean): boolean {
		if (item.role === "bashExecution") {
			this.shell(key, item, open);
			return true;
		}
		const { theme, lines } = this;
		const { violet, muted } = theme;
		const blank = " ".repeat(this.width);
		if (item.role === "user") {
			const pad = theme.prompt(blank);
			// pi-tui 以行首 OSC 133 标记为 Ctrl+↑/↓ 定位提问。
			lines.push("\x1b]133;A\x07" + pad);
			this.content(key, item.content, "prompt");
			lines.push("\x1b]133;B\x07\x1b]133;C\x07" + pad);
			return false;
		}
		const pad = theme.custom(blank);
		const label = (name: string) => violet(bold(`[${name}]`));
		const custom = (title: string, body?: MessageContent) => {
			lines.push(pad);
			this.heading(title + (body === undefined ? muted("  (Ctrl+O 展开)") : ""), theme.custom);
			if (body !== undefined) {
				lines.push(pad);
				this.content(key, body, "custom");
			}
			lines.push(pad);
		};
		if (item.role === "custom" && item.view === "raw") {
			custom(label(line(item.customType)), item.content);
			return false;
		}
		if (item.role === "custom") {
			const title = label("skill") + " " + line(item.details.name);
			custom(title, open ? skillMarkdown(item) : undefined);
		} else {
			const title = item.role === "branchSummary" ? label("分支摘要")
				: label("压缩摘要") + muted(`  压缩前 ${item.tokensBefore.toLocaleString()} tokens`);
			custom(title, open ? item.summary : undefined);
		}
		return true;
	}

	thinking({ key, text, active }: Extract<TranscriptItem, { kind: "thinking" }>, visible: boolean, open: boolean) {
		const { muted } = this.theme;
		if (!visible) {
			if (open) this.text(key, text.trim(), "thinking");
			this.heading(muted(open ? "收起思考" : active ? "› 正在思考…" : "› 展开思考"));
			return true;
		}
		const rows = this.wrap(key, text.trim(), "thinking");
		this.append(open ? rows : active ? rows.slice(-3) : rows.slice(0, 3));
		if (rows.length <= 3) return false;
		this.heading(muted(open ? "收起思考" : `… 展开思考  ·  ${rows.length} 行`));
		return true;
	}
}
