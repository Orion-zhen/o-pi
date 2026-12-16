import {
	CURSOR_MARKER, Input, ScrollView, Text, parseKey, truncateToWidth, visibleWidth,
	type Component, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { Workbench } from "../workbench/workbench.ts";
import { ButtonRow } from "./button-row.ts";
import { ChoiceList, measure, type ChoiceMenu } from "./choices.ts";
import { bold, closeIcon, line, plain, type Theme } from "./theme.ts";

type PopupText = string | ((theme: Theme, width: number) => string);
interface PopupBase {
	title: string;
	preferredWidth?: number;
	text?: PopupText;
	waitForDisplay?: true;
	cancel?(): void;
}

export type MenuContent = PopupBase & ChoiceMenu & { kind: "menu" };
export type PopupContent = MenuContent
	| PopupBase & { kind: "text"; text: PopupText }
	| PopupBase & { kind: "field"; initial?: string; placeholder: string; secret?: boolean; submit(value: string): void };

// 为四周的会话内容留出空间，pi-tui 另保证至少一格外边距。
export const overlayWidth = (columns: number) => Math.round(columns * 0.86);
export const overlayHeight = (rows: number) => Math.min(rows - 2, Math.round(rows * 0.82));

export class Popup implements Component {
	readonly capturesViewportInput = true;
	focused = false;
	private readonly input: Input;
	private readonly text = new Text("", 0, 0);
	private readonly body = new ScrollView(this.text);
	private list: ChoiceList | undefined;
	private scoped: boolean;
	private scopeCol = 0;
	private preferredWidth: number | undefined;
	private inner = 0;
	private listRow = 0;
	private fieldRow = -1;
	private scrollable = false;
	private buttons: ButtonRow<string> | undefined;

	constructor(
		private ui: Workbench, private content: PopupContent,
		private close: () => void, private back?: () => void,
	) {
		const { menu, field } = this;
		this.scoped = Boolean(menu?.scoped);
		if (typeof content.text === "string") this.text.setText(plain(content.text));
		this.input = new Input({ prompt: "› ", placeholder: line(field?.placeholder ?? menu?.search ?? ""), placeholderStyle: ui.theme.muted });
		this.input.setValue(line(field?.initial ?? menu?.initialSearch ?? ""));
		if (field) this.input.onSubmit = value => {
			this.close();
			field.submit(value);
		};
	}

	private get menu() { return this.content.kind === "menu" ? this.content : undefined; }
	private get field() { return this.content.kind === "field" ? this.content : undefined; }

	update(content: MenuContent) {
		this.content = content;
		this.invalidate();
	}

	invalidate() {
		this.preferredWidth = undefined;
		this.body.invalidate();
		this.input.invalidate();
		if (this.list) this.filter(this.list.page);
	}

	get width() {
		const inputWidth = this.field?.secret ? 0 : visibleWidth(this.input.getValue()) + 8;
		return Math.min(overlayWidth(this.ui.terminal.columns), Math.max(inputWidth, this.preferredWidth ??= this.measure()));
	}

	private measure() {
		if (this.content.preferredWidth !== undefined) return this.content.preferredWidth;
		const { title, text } = this.content;
		const { field } = this;
		const { choices, search, hint, manage } = this.menu ?? {};
		const body = typeof text === "function" ? text(this.ui.theme, 68) : plain(text ?? "");
		const paragraph = body.split("\n").reduce((widest, row) => Math.max(widest, visibleWidth(row)), 0);
		const prompt = Math.max(visibleWidth(field?.initial ?? ""), visibleWidth(field?.placeholder ?? search ?? ""));
		return Math.max(manage || hint ? 66 : 42, visibleWidth(line(title)) + 10, paragraph + 4, prompt + 8,
			visibleWidth(hint ?? "") + 6, choices ? measure(choices).width : 0);
	}

	private filter(page: number, reset = false) {
		const menu = this.menu;
		if (!menu) return;
		const current = this.list?.current;
		const preferred = !this.list ? menu.initialId : reset ? undefined : current?.id ?? current?.label;
		const list = new ChoiceList(this.ui.theme, menu, this.input.getValue(), this.scoped, this.inner, page, preferred);
		this.list = list;
		list.onSelect = () => {
			const item = list.current;
			if (!item) return;
			if (item.kind === "pick") (this.back ?? this.close)();
			if (item.kind === "action") this.close();
			item.run();
		};
	}

	cancel() {
		this.close();
		this.content.cancel?.();
	}

	handleInput(data: string) {
		const { input, body, content } = this;
		const key = parseKey(data);
		if (key === "escape") return this.back ? this.back() : this.cancel();
		if (key === "ctrl+c") {
			if (!this.menu?.search || !input.getValue()) return this.cancel();
			input.setValue("");
			if (this.list) this.filter(this.list.page, true);
			return;
		}
		// 用户打开的菜单可立即筛选，宿主弹窗须先显示再接受确认。
		if (this.tooSmall || content.waitForDisplay && !this.inner) return;
		if (content.kind === "menu" && !this.list) this.layout(this.width);
		const { list } = this;
		if (this.scrollable) {
			if (key === "pageUp") return body.scrollBy(-body.viewportHeight);
			if (key === "pageDown") return body.scrollBy(body.viewportHeight);
		}
		if (!list) {
			if (key === "up") return body.scrollBy(-1);
			if (key === "down") return body.scrollBy(1);
			if (content.kind === "field") return input.handleInput(data);
			if (key === "enter") this.cancel();
			return;
		}

		const { menu, current } = list;
		if (key && menu.shortcut?.(key, list)) return;
		if (menu.manage && key === "ctrl+g") return menu.manage(current?.id);
		if (current?.kind === "toggle" && current.use && key === "ctrl+enter") {
			this.close();
			return current.use();
		}
		if (menu.scoped && key === "tab") {
			this.scoped = !this.scoped;
			return this.filter(list.page, true);
		}
		if (key === "ctrl+s") {
			if (current?.kind !== "pick") return menu.save?.run();
			(this.back ?? this.close)();
			return current.setDefault();
		}
		const query = input.getValue();
		if (current?.kind === "toggle" && key === "space" && (!menu.spaceInSearch || !query)) return current.run();
		if (menu.search && key !== "enter") {
			input.handleInput(data);
			if (query !== input.getValue()) return this.filter(list.page, true);
		}
		return list.handleInput(data);
	}

	handleMouse(event: TuiMouseEvent) {
		const { x, y, type, button, width } = event;
		if (this.tooSmall) return { handled: true };
		const inner = { ...event, x: x - 2, width: width - 4 };
		if (type === "click" && button === "left" && y === 0) {
			if (x >= width - 4) this.cancel();
			else if (x >= this.scopeCol) {
				const offset = x - this.scopeCol;
				if (offset < 6 || (offset >= 13) !== this.scoped) this.handleInput("\t");
			}
		} else if (type === "wheel" && (y < this.listRow || !this.list)) this.body.scrollBy(event.wheelDelta ?? 0);
		else if (y === this.fieldRow && !this.field?.secret) this.input.handleMouse({ ...inner, y: 0 });
		else if (y === event.height - 1) {
			if (type === "click" && button === "left") {
				const key = this.buttons?.at(x - 3);
				if (key) this.handleInput(key);
			}
		} else if (y >= this.listRow) this.list?.handleMouse({ ...inner, y: y - this.listRow });
		else if (y > 0) return;
		return { handled: true };
	}

	private get tooSmall() {
		return this.ui.terminal.rows < 8 || this.ui.terminal.columns < 18;
	}

	private header(width: number) {
		const { accent, muted, teal } = this.ui.theme;
		const list = this.list;
		const count = list && list.choices.length > list.page ? muted(`  ${list.index + 1}/${list.choices.length}`) : "";
		const all = (this.scoped ? muted : teal)("全部");
		const scoped = (this.scoped ? teal : muted)("常用");
		const switcher = list?.menu.scoped && width >= 36 ? muted(" Tab  ") + all + muted(" / ") + scoped + " " : "";
		this.scopeCol = width - 4 - visibleWidth(switcher);
		const label = truncateToWidth(bold(line(this.content.title)) + count, this.scopeCol - 4, "…");
		return accent("╭─ ") + label + accent(" " + "─".repeat(this.scopeCol - visibleWidth(label) - 4)) + switcher + ` ${closeIcon} ` + accent("╮");
	}

	private footer(width: number, bodyLength: number) {
		const { accent, key, muted } = this.ui.theme;
		const hints = new ButtonRow<string>(width - 5, width < 50 ? 2 : 3);
		this.buttons = hints;
		const item = this.list?.current;
		const menu = this.list?.menu;
		if (this.field || item) hints.add(key("Enter", item?.kind === "toggle" ? "切换" : item?.kind === "pick" ? "选用" : "确认"), "\r");
		hints.add(key("Esc", this.back ? "返回" : "关闭"), "\x1b");
		if (menu?.save) hints.add(key("Ctrl+S", width < 42 ? "保存" : menu.save.label), "\x13");
		else if (item?.kind === "pick") hints.add(key("Ctrl+S", width < 42 ? "默认" : "设为默认"), "\x13");
		if (item?.kind === "toggle" && item.use) hints.add(key("Ctrl+Enter", "选用"), "\x1b[13;5u");
		if (menu?.manage) hints.add(key("Ctrl+G", "管理常用"), "\x07");
		if (this.scrollable) hints.add(muted(`PgUp/Dn  ${this.body.scrollTop + this.body.viewportHeight}/${bodyLength}`));
		return accent("╰─ ") + hints.text + accent(" " + "─".repeat(width - hints.width - 5) + "╯");
	}

	private layout(width: number) {
		const { field, menu } = this;
		const { search, choices } = menu ?? {};
		const inner = width - 4;
		const resized = this.inner !== inner;
		this.inner = inner;
		if (typeof this.content.text === "function") this.text.setText(this.content.text(this.ui.theme, inner));
		const body = this.body.render(inner);
		const rows = overlayHeight(this.ui.terminal.rows);
		const inset = rows >= 16;
		const beforeInput = rows >= 10 && Boolean(body.length && (search ? inset : field || choices));
		const afterInput = rows >= 10 && Boolean(search);
		const detail = rows >= 10 && choices?.some(item => item.detail);
		const hint = inset && menu?.hint;
		// 固定控件以外的行由正文和选项共享，短列表收起空行，长列表按可用高度翻页。
		const available = rows - 2 - (inset ? 2 : 0) - Number(Boolean(search || field))
			- Number(beforeInput) - Number(afterInput) - (detail ? 2 : 0) - (hint ? 1 : 0);
		const page = Math.max(1, available - Math.min(search ? Math.ceil(available / 2) + 1 : 4, body.length));
		if (choices && (resized || this.list?.page !== page)) this.filter(page);
		const items = this.list?.render(inner).slice(0, page) ?? [];
		const viewport = available - items.length;
		this.body.updateLayout(body.length, viewport, () => this.ui.requestRender());
		this.scrollable = body.length > viewport;
		return { inner, body, inset, beforeInput, afterInput, detail, hint, items, viewport };
	}

	render(width: number) {
		if (this.tooSmall) return [truncateToWidth("请放大终端", width, "")];
		const { inner, body, inset, beforeInput, afterInput, detail, hint, items, viewport } = this.layout(width);
		const { field } = this;
		const search = this.menu?.search;
		const { accent, field: input, muted, panel } = this.ui.theme;
		const lines = [this.header(width)];
		const add = (value = "") => lines.push(accent("│") + " " + truncateToWidth(value, inner, "…", true) + " " + accent("│"));
		if (inset) add();
		for (const value of body.slice(this.body.scrollTop, this.body.scrollTop + viewport)) add(value);
		if (beforeInput) add();
		if (field || search) {
			this.fieldRow = lines.length;
			this.input.focused = this.focused;
			if (field?.secret && this.input.getValue()) {
				add(input("› " + "•".repeat(Math.min(this.input.getValue().length, Math.max(0, inner - 3))) + CURSOR_MARKER));
			} else add(input(this.input.render(inner)[0] ?? ""));
		}
		if (afterInput) add();
		this.listRow = lines.length;
		for (const item of items) add(item);
		if (detail) {
			add();
			add(muted("  " + line(this.list?.current?.detail ?? "")));
		}
		if (hint) add(muted("  " + hint));
		if (inset) add();
		lines.push(this.footer(width, body.length));
		return lines.map(panel);
	}
}
