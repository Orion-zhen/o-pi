import {
	Input, matchesKey, parseKey, ScrollView, SelectList, Text, truncateToWidth, visibleWidth,
	type Component, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { SessionTab } from "../../protocol/panels.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { LiveTelemetryReport } from "../../harness/observability/telemetry/report/types.ts";
import { overlayHeight } from "../ui/popup.ts";
import { closeIcon } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { branchRows } from "./branches.ts";
import { statsText, telemetryText } from "./reports.ts";
import { panelLabel, SessionList, type PanelRow } from "./sessions.ts";

type Tab = "sessions" | SessionTab;
const tabs: { key: Tab; label: string }[] = [
	{ key: "sessions", label: "会话" }, { key: "tree", label: "分支" },
	{ key: "stats", label: "统计" }, { key: "telemetry", label: "遥测" },
];
const navigationKeys = ["up", "down", "pageUp", "pageDown", "enter", "tab", "shift+tab"];

export class SidePanel implements Component {
	readonly capturesViewportInput = true;
	focused = false;
	floating = false;
	tab: Tab = "sessions";
	private readonly sessions: SessionList;
	private questions = false;
	private telemetry: LiveTelemetryReport | undefined;
	private readonly text = new Text("", 0, 0);
	private readonly scroll = new ScrollView(this.text);
	private search: Input | undefined;
	private current: string | undefined;
	private cached: { rows: PanelRow[]; page: number; view: SelectList } | undefined;
	private inner = 0;
	private tabWidth = 0;
	private closeColumn = 0;
	private branchHint: { y: number; width: number } | undefined;
	dockedLines: string[] = [];

	constructor(private ui: Workbench) {
		this.sessions = new SessionList(ui, () => {
			this.invalidate();
			ui.requestRender();
		});
	}

	invalidate() {
		// 缩放或筛选会重建列表，结果暂时为空时仍保留上一次的选中项。
		this.current = this.cached?.view.getSelectedItem()?.value ?? this.current;
		this.cached = undefined;
		this.text.invalidate();
	}

	accept(event: HostEvent) {
		const { history } = this.ui;
		const cwd = this.ui.session?.cwd;
		switch (event.type) {
			case "selected":
				this.telemetry = undefined;
				return this.select(this.tab);
			case "telemetry":
				if (event.sessionId === this.ui.sessionId) this.telemetry = event.value;
				return;
			case "snapshot": case "offlineHistory":
				if (this.tab === "tree" && (history?.entries !== event.value?.entries || history?.leafId !== event.value?.leafId)) this.invalidate();
				return;
			case "sessions": this.sessions.history = event.value; break;
			case "activity": this.sessions.activity = event.value; break;
			case "historyInvalidated":
				if (this.tab !== "sessions" || !this.query || !cwd || event.workspaces && !event.workspaces.includes(cwd)) return;
				return this.filter();
			default: return;
		}
		if (this.tab === "sessions") this.invalidate();
	}

	endSearch() {
		if (!this.search) return;
		this.search = undefined;
		this.filter();
	}

	select(tab: Tab) {
		this.endSearch();
		this.tab = tab;
		this.questions = false;
		this.cached = undefined;
		this.current = undefined;
		this.scroll.scrollToStart();
	}

	private get page() {
		const { rows } = this.ui.terminal;
		const height = this.floating ? overlayHeight(rows) - 5 : rows - 3;
		return Math.max(1, height - Number(this.showBranchHint));
	}

	private get query() {
		return this.search?.getValue().trim().toLowerCase();
	}

	private filter() {
		if (this.tab === "sessions") this.sessions.filter(this.query);
		this.invalidate();
	}

	private get list() {
		if (this.tab !== "tree" && this.tab !== "sessions") return;
		const page = this.page;
		if (this.cached?.page === page) return this.cached;
		if (this.cached) this.invalidate();
		const { theme } = this.ui;
		const { rows, index } = this.tab === "tree"
			? branchRows(this.ui, this.questions, this.query, this.current)
			: this.sessions.rows(this.query, this.current);
		const listTheme = theme.listTheme(() => this.inner);
		const view = new SelectList(rows, rows.length > page ? Math.max(1, page - 1) : page, {
			...listTheme,
			noMatch: () => this.sessions.status || this.sessions.error ? "" : theme.muted(this.search ? "  无匹配项" : "暂无消息"),
			selectedText: text => this.focused ? listTheme.selectedText(text) : text.replace(/^→ /, "  "),
		}, {
			truncatePrimary: ({ item, maxWidth }) => panelLabel(item, maxWidth, theme),
		});
		view.setSelectedIndex(index);
		view.onSelect = ({ value }) => rows.find(row => row.value === value)?.run();
		this.cached = { rows, page, view };
		return this.cached;
	}

	get preferredWidth() {
		const list = this.list;
		if (list) return list.rows.reduce((width, row) => Math.max(width, visibleWidth(row.label) + (row.modified ? 18 : 8)), 44);
		const rows = this.report(0)?.split("\n") ?? [];
		return rows.reduce((width, row) => Math.max(width, visibleWidth(row) + 8), 44);
	}

	private report(width: number) {
		const { stats, theme } = this.ui;
		return this.tab === "stats" ? stats && statsText(stats, theme, width)
			: this.telemetry && telemetryText(this.telemetry, theme, width);
	}

	acceptsSearchInput(key: string | undefined) {
		return Boolean(this.search) || (this.tab === "sessions" || this.tab === "tree") && key === "/";
	}

	private get showBranchHint() {
		return this.tab === "tree" && !this.search;
	}

	private toggleQuestions() {
		this.questions = !this.questions;
		this.invalidate();
	}

	handleInput(data: string) {
		const key = parseKey(data);
		if (key === "escape") return this.search ? this.endSearch() : this.ui.leavePanel();
		if (!this.search && this.tab === "tree" && key === "ctrl+u") return this.toggleQuestions();
		if (!this.search && this.acceptsSearchInput(key)) {
			const placeholder = this.tab === "sessions" ? "搜索标题和正文" : "搜索分支";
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
		const list = this.list?.view;
		// 部分终端的 CSI 1~ / 4~ 仅能由 matchesKey 识别。
		if (matchesKey(data, "home")) return list ? list.setSelectedIndex(0) : this.scroll.scrollToStart();
		if (matchesKey(data, "end")) return list ? list.setSelectedIndex(Infinity) : this.scroll.scrollToEnd();
		if (list) return list.handleInput(data);
		if (key === "up") this.scroll.scrollBy(-1);
		if (key === "down") this.scroll.scrollBy(1);
		if (key === "pageUp") this.scroll.scrollBy(-this.page);
		if (key === "pageDown") this.scroll.scrollBy(this.page);
	}

	handleMouse(event: TuiMouseEvent) {
		const { type, button, y, x } = event;
		const header = Number(this.floating);
		const row = y - header - 2;
		if (type === "click" && button === "left" && y === header) {
			const tab = tabs[Math.floor((x - 2) / this.tabWidth)];
			if (x >= this.closeColumn) this.ui.leavePanel(true);
			else if (tab) this.select(tab.key);
		} else if (this.search && row === -1 && type === "press") {
			this.search.handleMouse({ ...event, y: 0, x: x - 2, width: this.inner });
		} else if (this.branchHint?.y === y && type === "click" && button === "left" && x >= 2 && x < 2 + this.branchHint.width) {
			this.toggleQuestions();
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
		if (!list) this.text.setText(this.report(inner) ?? muted("暂无数据"));
		const body = (list ?? this.scroll).render(inner);
		const page = floating ? Math.min(this.page, body.length) : this.page;
		if (!list) this.scroll.updateLayout(body.length, page, () => this.ui.requestRender());
		const start = list ? 0 : this.scroll.scrollTop;
		for (let i = 0; i < page; i++) add(body[start + i] ?? "");
		this.branchHint = undefined;
		if (this.showBranchHint) {
			const hint = key("Ctrl+U", this.questions ? "显示全部" : "只看提问");
			this.branchHint = { y: lines.length, width: visibleWidth(hint) };
			add(hint);
		}
		if (!this.focused) add(key("F6", "聚焦面板"));
		else if (this.search && this.sessions.error) add(danger("搜索失败 " + this.sessions.error));
		else if (this.search) add((this.sessions.status || key("Enter", "打开")) + "  " + key("Esc", "退出搜索"));
		else add(key("← →", "切换") + "  " + (list ? key("/", "搜索") + "  " : "") + key("Esc", "返回"));
		if (floating) lines.push(panel(frame("╰" + border + "╯")));
		else this.dockedLines = lines;
		return floating && !this.focused ? lines.map(this.ui.theme.backdrop) : lines;
	}
}
