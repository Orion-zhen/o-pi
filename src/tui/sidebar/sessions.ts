import { setTimeout as delay } from "node:timers/promises";
import { sliceByColumn, truncateToWidth, visibleWidth, type SelectItem } from "@earendil-works/pi-tui";
import { sessionList } from "../../gui/frontend/features/sessions/session-list.ts";
import { compileSearch } from "../../gui/host/catalog/search-matcher.ts";
import type { GuiSessionActivity, GuiSessionInfo } from "../../gui/shared/protocol/state.ts";
import type { SearchExcerpt, SessionSearchHit } from "../../gui/shared/session-search.ts";
import { bold, line, type Theme } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";

interface PanelItem extends SelectItem {
	modified?: number;
	match?: SessionSearchHit;
}

export interface PanelRow extends PanelItem {
	run(): void;
}

export class SessionList {
	history: GuiSessionInfo[] = [];
	activity: GuiSessionActivity[] = [];
	status = "";
	error = "";
	private controller: AbortController | undefined;
	private hits = new Map<string, SessionSearchHit>();

	constructor(private ui: Workbench, private changed: () => void) {}

	filter(query: string | undefined) {
		this.controller?.abort();
		this.hits.clear();
		this.error = this.status = "";
		const cwd = this.ui.session?.cwd;
		if (!cwd || !query) return;
		this.status = "搜索中…";
		const { host } = this.ui.client;
		this.controller = new AbortController();
		const signal = AbortSignal.any([host.workbenchSignal, this.controller.signal]);
		void host.track(this.scan(cwd, query, signal));
	}

	private async scan(cwd: string, query: string, signal: AbortSignal) {
		try {
			// 标题就地匹配，停顿后再扫描当前工作区的会话文件。
			await delay(250, undefined, { signal });
			for await (const { hits, scanned, total } of this.ui.client.host.sessionSearch.search(cwd, query, signal)) {
				if (signal.aborted) return;
				for (const hit of hits) this.hits.set(hit.path, hit);
				this.status = scanned === total ? "" : `搜索中 ${scanned}/${total}`;
				this.changed();
			}
		} catch (error) {
			if (signal.aborted) return;
			this.error = line(error instanceof Error ? error.message : String(error));
			this.status = "";
			this.changed();
		}
	}

	rows(query: string | undefined, current: string | undefined) {
		const { history, activity, ui } = this;
		const { accent, good, muted, warning } = ui.theme;
		const items = sessionList(history, activity.map(item => ({ ...item, unread: false })), ui.sessionId);
		const matchTitle = query ? compileSearch(query) : undefined;
		const titles: PanelRow[] = [], messages: PanelRow[] = [];
		// 未打开搜索框时显示新建入口，搜索框为空时仅显示已有会话。
		if (query === undefined) titles.push({ value: "new", label: accent("+") + " 新建会话", run: () => ui.navigate({ action: "new" }) });
		for (const item of items) {
			if (item.cwd !== ui.session?.cwd) continue;
			const title = line(item.title).trim();
			const excerpt = matchTitle?.([title]);
			const match: SessionSearchHit | undefined = excerpt ? { path: item.key, source: "title", excerpt } : this.hits.get(item.key);
			if (query && !match) continue;
			const state = item.activity?.state;
			const icon = state === "waiting" ? warning("!") : state === "running" ? good("●") : item.selected ? accent("●") : muted("·");
			const rows = match && match.source !== "title" ? messages : titles;
			rows.push({
				value: item.key, modified: Date.parse(item.modified), ...(match && { match }),
				label: icon + " " + (item.selected ? accent(bold(title)) : title),
				run: () => ui.navigate({ action: "openSession", ...item.target }),
			});
		}
		const rows = titles.concat(messages);
		return { rows, index: rows.findIndex(row => row.value === current) };
	}
}

function age(modified: number) {
	const minutes = Math.floor((Date.now() - modified) / 60_000);
	if (minutes < 1) return "刚刚";
	if (minutes < 60) return `${minutes}分钟前`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}小时前`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days}天前`;
	return days < 365 ? `${Math.floor(days / 30)}个月前` : `${Math.floor(days / 365)}年前`;
}

function excerptText({ text, ranges }: SearchExcerpt, width: number, theme: Theme) {
	// 宿主给出 UTF-16 区间，先切原文再按终端列宽裁剪，保证首个命中可见。
	const [start, end] = ranges[0];
	const before = line(text.slice(0, start));
	const size = visibleWidth(before);
	const spare = Math.max(0, Math.min(Math.floor(width / 3), width - visibleWidth(line(text.slice(start, end)))));
	let result = size <= spare ? before : spare > 1 ? "…" + sliceByColumn(before, size - spare + 1, spare - 1, true) : "";
	let last = start;
	for (const [from, to] of ranges) {
		result += line(text.slice(last, from)) + theme.warning(bold(line(text.slice(from, to))));
		last = to;
	}
	return truncateToWidth(result + line(text.slice(last)), width, "…");
}

export function panelLabel(item: PanelItem, width: number, theme: Theme) {
	const { label, match, modified } = item;
	if (match) {
		const prefix = match.source === "title" ? sliceByColumn(label, 0, 2, true)
			: truncateToWidth(label, Math.floor(width * 0.4), "…") + theme.muted(match.source === "user" ? "  你 " : "  助手 ");
		return prefix + excerptText(match.excerpt, Math.max(0, width - visibleWidth(prefix)), theme);
	}
	if (width < 20 || modified === undefined) return truncateToWidth(label, width, "…");
	const time = age(modified);
	return truncateToWidth(label, width - visibleWidth(time) - 2, "…", true) + "  " + theme.muted(time);
}
