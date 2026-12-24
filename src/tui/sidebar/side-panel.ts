import {
	Input, matchesKey, parseKey, ScrollView, Text, truncateToWidth, visibleWidth,
	type Component, type SelectItem, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { HostEvent } from "../../protocol/events.ts";
import { overlayHeight } from "../ui/popup.ts";
import { closeIcon, fileLabel } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { ButtonRow } from "../ui/button-row.ts";
import { ClickList } from "../ui/choices.ts";
import { FileList } from "./files.ts";
import { branchRows } from "./branches.ts";
import { statsText } from "../ui/reports.ts";
import { panelLabel, SessionList, type PanelRow } from "./sessions.ts";

const tabs = [
	{ key: "sessions", label: "会话" }, { key: "tree", label: "分支" },
	{ key: "files", label: "文件" }, { key: "stats", label: "统计" },
] as const;
type Tab = typeof tabs[number]["key"];
const navigationKeys = ["up", "down", "pageUp", "pageDown", "enter", "tab", "shift+tab"];

// pi-tui 原样返回传入的行，但只声明了 SelectItem 类型。
const panelRow = (item: SelectItem) => item as PanelRow;

export class SidePanel implements Component {
	readonly capturesViewportInput = true;
	focused = false;
	tab: Tab = "sessions";
	private readonly sessions: SessionList;
	private questions = false;
	private readonly text = new Text("", 0, 0);
	private readonly scroll = new ScrollView(this.text);
	private search: Input | undefined;
	// 文件树和 Git 变更各自记住位置，其他列表只在当前页内保留。
	private selected: { files?: string; changes?: string; temporary?: string } = {};
	private cached: { page: number; view: ClickList; width: number; jump(index: number): void } | undefined;
	private inner = 0;
	private tabWidth = 0;
	private closeColumn = 0;
	private shortcuts: { y: number; buttons: ButtonRow<string> } | undefined;
	private files: FileList | undefined;
	dockedLines: string[] = [];

	constructor(private ui: Workbench) {
		this.sessions = new SessionList(ui, () => this.changed("sessions"));
	}

	get floating() { return this.ui.terminal.columns < 100; }

	private changed(tab: Tab) {
		if (this.tab === tab) this.invalidate();
		this.ui.requestRender();
	}

	invalidate() {
		this.cached = undefined;
		this.text.invalidate();
	}

	accept(event: HostEvent) {
		const { history } = this.ui;
		switch (event.type) {
			case "selected": {
				this.resetTab();
				const next = event.session?.cwd;
				if (next !== this.files?.cwd) {
					this.files?.cancel();
					this.files = next ? new FileList(this.ui, next, () => this.changed("files")) : undefined;
					this.selected = {};
				}
				return;
			}
			case "snapshot": case "offlineHistory":
				if (this.tab === "tree" && (history?.entries !== event.value?.entries || history?.leafId !== event.value?.leafId)) this.invalidate();
				return;
			case "sessions": this.sessions.history = event.value; break;
			case "activity": this.sessions.activity = event.value; break;
			case "historyInvalidated":
				if (this.tab === "sessions" && this.sessions.filter(this.query, event.workspaces)) this.invalidate();
				return;
			default: return;
		}
		if (this.tab === "sessions") this.invalidate();
	}

	refreshFiles() {
		if (this.tab === "files") this.files?.refresh();
	}

	endSearch() {
		if (!this.search) return;
		this.search = undefined;
		if (this.tab === "files") delete this.selected.temporary;
		this.filter();
	}

	private resetTab() {
		this.endSearch();
		delete this.selected.temporary;
		this.questions = false;
		this.scroll.scrollToStart();
		this.invalidate();
	}

	select(tab: Tab) {
		this.resetTab();
		this.tab = tab;
		this.refreshFiles();
	}

	private get page() {
		const { rows } = this.ui.terminal;
		const height = this.floating ? overlayHeight(rows) - 5 : rows - 3;
		return Math.max(1, height - Number(this.showShortcuts));
	}

	private get query() {
		return this.search?.getValue().trim().toLowerCase();
	}

	private filter() {
		if (this.tab === "sessions") this.sessions.filter(this.query);
		if (this.tab === "files") this.files?.filter(this.query);
		this.invalidate();
	}

	private get listKey() {
		if (this.tab !== "files" || this.search) return "temporary";
		return this.files?.changes ? "changes" : "files";
	}

	private rows(current: string | undefined): { rows: PanelRow[]; index?: number; empty?: string } {
		if (this.tab === "tree") return branchRows(this.ui, this.questions, this.query, current);
		if (this.tab === "files") return this.files?.rows(this.query) ?? { rows: [], empty: this.ui.theme.muted("请先选择会话") };
		return { rows: this.sessions.rows(this.query) };
	}

	private get list() {
		if (this.tab === "stats") return;
		const page = this.page;
		if (this.cached?.page === page) return this.cached;
		const { theme } = this.ui;
		const key = this.listKey;
		const current = this.selected[key];
		const { rows, index, empty } = this.rows(current);
		const listTheme = theme.listTheme(() => this.inner);
		const view = new ClickList(rows, rows.length > page ? Math.max(1, page - 1) : page, {
			...listTheme,
			noMatch: () => empty ?? (this.sessions.status ? "" : theme.muted(this.search ? "  无匹配项" : "暂无消息")),
			selectedText: text => this.focused ? listTheme.selectedText(text) : text.replace(/^→ /, "  "),
		}, {
			truncatePrimary: ({ item, maxWidth }) => this.tab === "files" ? fileLabel(item.label, maxWidth) : panelLabel(panelRow(item), maxWidth, theme),
		});
		const remember = (item: SelectItem | null) => {
			if (item) this.selected[key] = item.value;
		};
		view.onSelectionChange = remember;
		view.onSelect = item => panelRow(item).run();
		// 程序跳转不会触发 onSelectionChange，空列表保留原位置。
		const jump = (index: number) => {
			view.setSelectedIndex(index);
			remember(view.getSelectedItem());
		};
		jump(index ?? (current ? rows.findIndex(row => row.value === current) : 0));
		let width: number | undefined;
		this.cached = {
			page, view, jump,
			get width() {
				return width ??= rows.reduce((max, row) => Math.max(max, visibleWidth(row.label) + (row.modified ? 18 : 8)), 44);
			},
		};
		return this.cached;
	}

	get preferredWidth() {
		const list = this.list;
		if (list) return list.width;
		const { stats, theme } = this.ui;
		if (!stats) return 44;
		return statsText(stats, theme, 0).split("\n").reduce((max, row) => Math.max(max, visibleWidth(row) + 8), 44);
	}

	acceptsSearchInput(key: string | undefined) {
		if (this.search || this.tab === "files" && key === "@") return true;
		return key === "/" && this.tab !== "stats";
	}

	private get showShortcuts() {
		return (this.tab === "tree" || this.tab === "files") && !this.search;
	}

	private toggleQuestions() {
		this.questions = !this.questions;
		this.invalidate();
	}

	handleInput(data: string) {
		const key = parseKey(data);
		if (key === "escape") return this.search ? this.endSearch() : this.ui.leavePanel();
		if (!this.search && this.tab === "tree" && key === "ctrl+u") return this.toggleQuestions();
		if (this.tab === "files" && this.files) {
			if (key === "ctrl+g") {
				this.endSearch();
				const path = this.selected[this.listKey];
				this.files.toggleChanges();
				if (path) this.selected[this.listKey] ??= path;
				return;
			}
			if (key === "@") {
				const item = this.list?.view.getSelectedItem();
				const row = item && panelRow(item);
				if (row?.reference) return row.reference();
				return this.ui.flash("请选择可引用的文件");
			}
		}
		if (!this.search && key === "/" && this.acceptsSearchInput(key)) {
			const current = this.selected[this.listKey];
			if (current) this.selected.temporary = current;
			const placeholder = this.tab === "sessions" ? "搜索标题和正文" : this.tab === "files" ? "搜索文件路径" : "搜索分支";
			this.search = new Input({ prompt: "/ ", placeholder, placeholderStyle: this.ui.theme.muted });
			return this.filter();
		}
		if (this.search && (!key || !navigationKeys.includes(key))) {
			const previous = this.query;
			this.search.handleInput(data);
			if (previous !== this.query) this.filter();
			return;
		}
		const previous = key === "left" || key === "shift+tab";
		if (previous || key === "right" || key === "tab") {
			const index = tabs.findIndex(tab => tab.key === this.tab);
			const tab = tabs[(index + (previous ? -1 : 1) + tabs.length) % tabs.length];
			if (tab) this.select(tab.key);
			return;
		}
		const list = this.list;
		// 部分终端的 CSI 1~ / 4~ 仅能由 matchesKey 识别。
		if (matchesKey(data, "home")) return list ? list.jump(0) : this.scroll.scrollToStart();
		if (matchesKey(data, "end")) return list ? list.jump(Infinity) : this.scroll.scrollToEnd();
		if (list) return list.view.handleInput(data);
		if (key === "up") this.scroll.scrollBy(-1);
		if (key === "down") this.scroll.scrollBy(1);
		if (key === "pageUp") this.scroll.scrollBy(-this.page);
		if (key === "pageDown") this.scroll.scrollBy(this.page);
	}

	handleMouse(event: TuiMouseEvent) {
		const { type, button, y, x } = event;
		if (type === "click" && !this.focused) return;
		const header = Number(this.floating);
		const row = y - header - 2;
		if (type === "click" && button === "left" && y === header) {
			const tab = tabs[Math.floor((x - 2) / this.tabWidth)];
			if (x >= this.closeColumn) this.ui.leavePanel(true);
			else if (tab) this.select(tab.key);
		} else if (this.search && row === -1 && type === "press") {
			this.search.handleMouse({ ...event, y: 0, x: x - 2, width: this.inner });
		} else if (this.shortcuts?.y === y && type === "click" && button === "left") {
			const key = this.shortcuts.buttons.at(x - 2);
			if (key) this.handleInput(key);
		} else if (type === "wheel" || row >= 0 && row < this.page) {
			const list = this.list?.view;
			if (list) {
				const result = list.handleMouse({ ...event, y: row });
				if (result) return result;
			} else if (event.wheelDelta) this.scroll.scrollBy(event.wheelDelta);
		}
		return { handled: true, focus: type === "press" && button === "left" };
	}

	render(width: number) {
		const { accent, key, muted, panel, rule, selected, field, danger } = this.ui.theme;
		const floating = this.floating;
		const inner = Math.max(1, width - (floating ? 4 : 3));
		this.inner = inner;
		const frame = this.focused ? accent : rule;
		const lines: string[] = [];
		const add = (value: string) => lines.push(panel(frame("│") + " " + truncateToWidth(value, inner, "…", true) + " " + (floating ? frame("│") : "")));
		const border = "─".repeat(Math.max(0, width - 2));
		if (floating) lines.push(panel(frame("╭" + border + "╮")));
		const space = Math.max(0, inner - visibleWidth(closeIcon));
		this.closeColumn = 2 + space;
		this.tabWidth = Math.max(1, Math.floor(space / tabs.length));
		const header = tabs.map(({ key, label }) => {
			const title = this.tabWidth < 4 ? label.slice(0, 1) : label;
			const inset = " ".repeat(Math.max(0, Math.floor((this.tabWidth - visibleWidth(title)) / 2)));
			return (key === this.tab ? selected : muted)(truncateToWidth(inset + title, this.tabWidth, "", true));
		}).join("");
		add(truncateToWidth(header, space, "", true) + muted(closeIcon));
		if (this.search) {
			this.search.focused = this.focused;
			add(field(this.search.render(inner)[0] ?? ""));
		} else add(rule("─".repeat(inner)));
		const list = this.list?.view;
		if (!list) this.text.setText(this.ui.stats ? statsText(this.ui.stats, this.ui.theme, inner) : muted("暂无数据"));
		const body = (list ?? this.scroll).render(inner);
		const page = floating ? Math.min(this.page, body.length) : this.page;
		if (!list) this.scroll.updateLayout(body.length, page, () => this.ui.requestRender());
		const start = list ? 0 : this.scroll.scrollTop;
		for (let i = 0; i < page; i++) add(body[start + i] ?? "");
		this.shortcuts = undefined;
		if (this.showShortcuts) {
			const buttons = new ButtonRow<string>(inner, 2);
			if (this.tab === "files") {
				buttons.add(key("Enter", this.files?.changes ? "差异" : "打开"), "\r");
				buttons.add(key("@", "引用"), "@");
				buttons.add(key("Ctrl+G", this.files?.changes ? "全部" : "变更"), "\x07");
			} else buttons.add(key("Ctrl+U", this.questions ? "显示全部" : "只看提问"), "\x15");
			this.shortcuts = { y: lines.length, buttons };
			add(buttons.text);
		}
		const status = this.sessions.status;
		if (!this.focused) add(key("F6", "聚焦面板"));
		else if (status && "error" in status) add(danger("搜索失败 " + status.error));
		else if (this.search) add((status?.progress ?? key("Enter", "打开")) + "  " + key("Esc", "退出搜索"));
		else add(key("← →", "切换") + "  " + (list ? key("/", "搜索") + "  " : "") + key("Esc", "返回"));
		if (floating) lines.push(panel(frame("╰" + border + "╯")));
		else this.dockedLines = lines;
		return floating && !this.focused ? lines.map(this.ui.theme.backdrop) : lines;
	}
}
