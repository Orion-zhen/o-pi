import { parseKey, truncateToWidth, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { ButtonRow } from "./button-row.ts";
import { ChoiceList, filterChoices, type Choice } from "./choices.ts";
import { popupInput, type MenuContent, type PopupFrame } from "./popup.ts";
import { line } from "./theme.ts";

export class MenuPopup implements Component {
	readonly capturesViewportInput = true;
	focused = false;
	private readonly search;
	private scoped: boolean;
	private list: ChoiceList | undefined;
	private inner = 0;
	private listRow = 0;
	private searchRow = 0;
	private scopeCol = 0;

	constructor(private frame: PopupFrame, private menu: MenuContent, private back?: () => void) {
		this.scoped = !!menu.scoped;
		if (menu.search) this.search = popupInput(frame.ui.theme, menu.search, menu.initialSearch);
	}

	get width() { return this.frame.width(this.search); }

	cancel() { this.frame.cancel(); }

	update(menu: MenuContent) {
		this.menu = menu;
		this.invalidate();
	}

	invalidate() {
		this.frame.invalidate(this.menu);
		if (this.list) this.filter(this.list.page);
	}

	private filter(page: number, reset = false) {
		const current = this.list?.current;
		const preferred = !this.list ? this.menu.initialId : reset ? undefined : current?.id ?? current?.label;
		const query = this.search?.getValue() ?? "";
		const choices = filterChoices(this.menu, query, this.scoped);
		const list = this.createList(choices, page);
		if (preferred) list.setSelectedIndex(choices.findIndex(item => (item.id ?? item.label) === preferred));
		else if (!query) list.setSelectedIndex(choices.findIndex(item => item.kind === "pick" && item.checked));
		return list;
	}

	private createList(choices: Choice[], page: number) {
		return this.list = new ChoiceList(this.frame.ui.theme, choices, this.inner, page, item => {
			if (item.kind === "pick") (this.back ?? this.frame.close)();
			if (item.kind === "action") this.frame.close();
			item.run();
		});
	}

	handleInput(data: string) {
		const { menu, frame, search } = this;
		const key = parseKey(data);
		if (key === "escape") return this.back ? this.back() : this.cancel();
		if (key === "ctrl+c") {
			if (!search?.getValue()) return this.cancel();
			search.setValue("");
			if (this.list) this.filter(this.list.page, true);
			return;
		}
		if (frame.handleKey(key)) return;
		const list = this.list ?? this.layout(this.width).list;
		const { current } = list;
		if (key && current?.id && menu.shortcut?.(key, current.id, list.choices)) return;
		if (menu.manage && key === "ctrl+g") return menu.manage(current?.id);
		if (current?.kind === "toggle" && current.use && key === "ctrl+enter") {
			this.frame.close();
			return current.use();
		}
		if (menu.scoped && key === "tab") {
			this.scoped = !this.scoped;
			return this.filter(list.page, true);
		}
		if (key === "ctrl+s") {
			if (current?.kind !== "pick") return menu.save?.run();
			(this.back ?? this.frame.close)();
			return current.setDefault();
		}
		const query = search?.getValue();
		if (current?.kind === "toggle" && key === "space" && (!menu.spaceInSearch || !query)) return current.run();
		if (search && key !== "enter") {
			search.handleInput(data);
			if (query !== search.getValue()) return this.filter(list.page, true);
		}
		list.handleInput(data);
	}

	handleMouse(event: TuiMouseEvent) {
		if (this.frame.handleMouse(event, this)) return { handled: true };
		const { x, y, type, button, width } = event;
		const inner = { ...event, x: x - 2, width: width - 4 };
		if (type === "click" && button === "left" && y === 0 && x >= this.scopeCol) {
			const offset = x - this.scopeCol;
			if (offset < 6 || (offset >= 13) !== this.scoped) this.handleInput("\t");
		} else if (type === "wheel" && y < this.listRow) this.frame.body.scrollBy(event.wheelDelta ?? 0);
		else if (this.search && y === this.searchRow) this.search.handleMouse({ ...inner, y: 0 });
		else if (y >= this.listRow && y < event.height - 1) this.list?.handleMouse({ ...inner, y: y - this.listRow });
		else if (y > 0 && type !== "wheel") return;
		return { handled: true };
	}

	private buttons(hints: ButtonRow<string>, width: number, item: ChoiceList["current"]) {
		const { key } = this.frame.ui.theme;
		const { menu } = this;
		if (item) hints.add(key("Enter", item.kind === "toggle" ? "切换" : item.kind === "pick" ? "选用" : "确认"), "\r");
		hints.add(key("Esc", this.back ? "返回" : "关闭"), "\x1b");
		if (menu.save) hints.add(key("Ctrl+S", width < 42 ? "保存" : menu.save.label), "\x13");
		else if (item?.kind === "pick") hints.add(key("Ctrl+S", width < 42 ? "默认" : "设为默认"), "\x13");
		if (item?.kind === "toggle" && item.use) hints.add(key("Ctrl+Enter", "选用"), "\x1b[13;5u");
		if (menu.manage) hints.add(key("Ctrl+G", "管理常用"), "\x07");
	}

	private layout(width: number) {
		const layout = this.frame.layout(width);
		const { inner, body, rows, inset } = layout;
		const { menu, search } = this;
		const beforeInput = rows >= 10 && body.length > 0 && (!search || inset);
		const afterInput = rows >= 10 && !!search;
		const detail = rows >= 10 && menu.choices.some(item => item.detail);
		const hint = inset && menu.hint;
		// 固定控件以外的行由正文和选项共享，短列表收起空行，长列表按可用高度翻页。
		const available = layout.available - Number(!!search) - Number(beforeInput) - Number(afterInput) - (detail ? 2 : 0) - (hint ? 1 : 0);
		const page = Math.max(1, available - Math.min(search ? Math.ceil(available / 2) + 1 : 4, body.length));
		const resized = this.inner !== inner;
		this.inner = inner;
		let list = this.list;
		if (!list) list = this.filter(page);
		else if (resized || list.page !== page) {
			const { choices, index } = list;
			list = this.createList(choices, page);
			list.setSelectedIndex(index);
		}
		return { layout, list, available, beforeInput, afterInput, detail, hint };
	}

	render(width: number) {
		if (this.frame.tooSmall) return [truncateToWidth("请放大终端", width, "")];
		const { layout, list, available, beforeInput, afterInput, detail, hint } = this.layout(width);
		const { field, muted, teal } = this.frame.ui.theme;
		const items = list.render(this.inner).slice(0, list.page);
		const viewport = available - items.length;
		const controls = beforeInput ? [""] : [];
		const start = 1 + Number(layout.inset) + Math.min(viewport, layout.body.length);
		if (this.search) {
			this.searchRow = start + controls.length;
			this.search.focused = this.focused;
			controls.push(field(this.search.render(this.inner)[0] ?? ""));
		}
		if (afterInput) controls.push("");
		this.listRow = start + controls.length;
		controls.push(...items);
		if (detail) controls.push("", muted("  " + line(list.current?.detail ?? "")));
		if (hint) controls.push(muted("  " + hint));
		const count = list.choices.length > list.page ? muted(`  ${list.index + 1}/${list.choices.length}`) : "";
		const switcher = this.menu.scoped && width >= 36 ? muted(" Tab  ") + (this.scoped ? muted : teal)("全部")
			+ muted(" / ") + (this.scoped ? teal : muted)("常用") + " " : "";
		this.scopeCol = width - 4 - visibleWidth(switcher);
		this.buttons(layout.buttons, width, list.current);
		return this.frame.draw(layout, controls, count, switcher);
	}
}
