import {
	Input, parseKey, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi,
	type Component, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import type { FilePreview } from "../../protocol/workspace.ts";
import { highlightCode } from "../transcript/highlight.ts";
import { imagePreview } from "../transcript/image-preview.ts";
import { ButtonRow } from "../ui/button-row.ts";
import { overlayHeight, overlayWidth } from "../ui/popup.ts";
import { bold, closeIcon, fileLabel, line, plain, type Theme } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";

function previewLines(theme: Theme, file: FilePreview, diff: boolean) {
	const { content, diffs, diffError } = file;
	if (diff) {
		if (diffError) return [theme.danger(line(diffError))];
		return diffs.flatMap(part => [theme.accent(bold(part.title)), ...theme.diff(plain(part.text)).split("\n")]);
	}
	if (content.kind === "unavailable") return [theme.muted(content.reason)];
	if (content.kind === "deleted") return [theme.muted("文件已删除")];
	if (content.kind === "pdf") return [theme.muted("终端不支持 PDF 预览")];
	if (content.kind === "image") return [theme.muted("加载图片…")];
	if (!content.text) return [theme.muted("空文件")];
	const code = plain(content.text).replace(/\n$/, "");
	return highlightCode(theme, code, file.path.split(".").at(-1));
}

export class FilePreviewView implements Component {
	readonly capturesViewportInput = true;
	focused = false;
	private file: FilePreview | undefined;
	private lines: string[] = [];
	private searchable: { text: string; row: number }[] = [];
	private inner = 0;
	private page = 1;
	private top = 0;
	private search: Input | undefined;
	private matches: number[] = [];
	private match = 0;
	private buttons: ButtonRow<string> | undefined;
	private image: AbortController | undefined;

	constructor(private ui: Workbench, private scope: WorkspaceState, private path: string, private diff: boolean, readonly cancel: () => void) {
		scope.openFile(path);
	}

	get width() { return overlayWidth(this.ui.terminal.columns); }
	private get hasDiff() { return Boolean(this.file?.diffs.length || this.file?.diffError); }

	dispose() {
		this.image?.abort();
		this.scope.selectPreview(undefined);
	}

	invalidate() { this.inner = 0; }

	private async loadImage(token: string, width: number, height: number) {
		const request = this.image = new AbortController();
		try {
			const bytes = await this.ui.client.readImageResource(token, request.signal);
			const lines = await imagePreview(bytes, width, height);
			if (!request.signal.aborted) this.lines = lines ?? ["无法显示图片"];
		} catch (error) {
			if (!request.signal.aborted) this.lines = [this.ui.theme.danger(line(error instanceof Error ? error.message : String(error)))];
		}
		if (!request.signal.aborted) this.ui.requestRender();
	}

	private layout(width: number, page: number) {
		const result = this.scope.read().preview?.result;
		const file = result?.state === "ready" ? result.value : undefined;
		const resizeImage = file?.content.kind === "image" && this.page !== page;
		this.page = page;
		if (file && this.file === file && this.inner === width && !resizeImage) return;
		this.image?.abort();
		this.inner = width;
		this.searchable = [];
		this.file = file;
		const { theme } = this.ui;
		if (!file) {
			this.lines = [result?.state === "error" ? theme.danger(line(result.message)) : theme.muted("正在读取…")];
			return;
		}
		this.diff &&= this.hasDiff;
		const source = previewLines(theme, file, this.diff);
		const numbered = !this.diff && file.content.kind === "text" && file.content.text.length > 0;
		const gutter = numbered ? String(source.length).length + 2 : 0;
		const room = width - gutter;
		this.lines = [];
		for (const [i, text] of source.entries()) {
			// 搜索逻辑行，跳转到折行后的屏幕坐标，行号不参与匹配。
			this.searchable.push({ text: stripTerminalSequences(text).toLowerCase(), row: this.lines.length });
			const prefix = numbered ? theme.muted(String(i + 1).padStart(gutter - 2) + "  ") : "";
			if (visibleWidth(text) <= room) this.lines.push(prefix + text);
			else for (const [j, part] of wrapTextWithAnsi(text, room).entries()) this.lines.push((j ? " ".repeat(gutter) : prefix) + part);
		}
		if (!this.diff && file.content.kind === "image") void this.loadImage(file.content.token, width, page);
		if (this.search) this.find();
	}

	private find() {
		const query = this.search?.getValue().toLowerCase();
		this.matches = [];
		this.match = 0;
		if (!query) return;
		for (const { text, row } of this.searchable) {
			if (text.includes(query)) this.matches.push(row);
		}
		this.jump(0);
	}

	private jump(delta: number) {
		const count = this.matches.length;
		if (!count) return;
		this.match = (this.match + delta + count) % count;
		this.top = (this.matches[this.match] ?? 0) - Math.floor(this.page / 2);
	}

	handleInput(data: string) {
		const key = parseKey(data);
		if (key === "ctrl+c") return this.cancel();
		if (this.search) {
			if (key === "escape") { this.search = undefined; this.matches = []; return; }
			if (key === "enter" || key === "down") return this.jump(1);
			if (key === "shift+enter" || key === "up") return this.jump(-1);
			const before = this.search.getValue();
			this.search.handleInput(data);
			if (this.search.getValue() !== before) this.find();
			return;
		}
		if (key === "escape") return this.cancel();
		if (key === "@" && this.file && this.file.content.kind !== "deleted") {
			this.cancel();
			return this.ui.referenceFile(this.path);
		}
		if (key === "d" && this.hasDiff) {
			this.diff = !this.diff;
			this.top = 0;
			return this.invalidate();
		}
		if (key === "/" && (this.diff || this.file?.content.kind === "text")) {
			this.search = new Input({ prompt: "/ ", placeholder: "搜索当前内容", placeholderStyle: this.ui.theme.muted });
		}
		if (key === "up") this.top--;
		if (key === "down") this.top++;
		if (key === "pageUp") this.top -= this.page;
		if (key === "pageDown") this.top += this.page;
		if (key === "home") this.top = 0;
		if (key === "end") this.top = this.lines.length;
	}

	handleMouse(event: TuiMouseEvent) {
		const { x, y, width, height, type, button } = event;
		if (type === "wheel") this.top += event.wheelDelta ?? 0;
		else if (type === "click" && button === "left") {
			if (y === 0 && x >= width - 4) this.cancel();
			if (y === height - 1) {
				const key = this.buttons?.at(x - 3);
				if (key) this.handleInput(key);
			}
		} else if (type === "press" && y === height - 2 && this.search) {
			this.search.handleMouse({ ...event, y: 0, x: x - 2, width: this.inner });
		} else if (y > 0 && y <= this.page) return;
		return { handled: true };
	}

	render(width: number) {
		const height = overlayHeight(this.ui.terminal.rows);
		if (width < 16 || height < 5) return [truncateToWidth("请放大终端", width)];
		this.layout(width - 4, height - 2 - Number(Boolean(this.search)));
		const { accent, panel, selected, key, muted, field } = this.ui.theme;
		const title = fileLabel(bold(line(this.path)) + (this.diff ? "  差异" : ""), width - 8);
		const lines = [accent("╭─ ") + title + accent(" " + "─".repeat(width - 8 - visibleWidth(title))) + ` ${closeIcon} ` + accent("╮")];
		const add = (value: string) => lines.push(accent("│") + " " + truncateToWidth(value, this.inner, "…", true) + " " + accent("│"));
		this.top = Math.max(0, Math.min(this.top, this.lines.length - this.page));
		for (let i = this.top; i < this.top + this.page; i++) {
			const text = this.lines[i] ?? "";
			add(i === this.matches[this.match] ? selected(text) : text);
		}
		const buttons = this.buttons = new ButtonRow<string>(width - 5, 2);
		if (this.search) {
			this.search.focused = this.focused;
			add(field(this.search.render(this.inner)[0] ?? ""));
			buttons.add(key("Esc", "退出搜索"), "\x1b");
			buttons.add(key("Enter", "下一处"), "\r");
			buttons.add(muted(`${this.matches.length ? this.match + 1 : 0}/${this.matches.length}`));
		} else {
			buttons.add(key("Esc", "返回"), "\x1b");
			if (this.diff || this.file?.content.kind === "text") buttons.add(key("/", "搜索"), "/");
			if (this.hasDiff) buttons.add(key("d", this.diff ? "原文" : "差异"), "d");
			if (this.file && this.file.content.kind !== "deleted") buttons.add(key("@", "引用"), "@");
			if (this.lines.length > this.page) buttons.add(muted(`${this.top + 1}/${this.lines.length}`));
		}
		lines.push(accent("╰─ ") + buttons.text + accent(" " + "─".repeat(width - 5 - buttons.width) + "╯"));
		return lines.map(panel);
	}
}
