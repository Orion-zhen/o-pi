import { sliceByColumn, truncateToWidth, visibleWidth, type SelectItem } from "@earendil-works/pi-tui";
import { sessionList } from "../../client/session-list.ts";
import { searchSessions } from "../../client/session-search.ts";
import { compileSearchTerms, type SearchExcerpt, type SearchMatcher } from "../../harness/session/history/match-search-terms.ts";
import type { SessionActivity } from "../../protocol/session-snapshot.ts";
import type { SessionInfo } from "../../harness/session/history/types.ts";
import type { SessionSearchHit } from "../../protocol/session-search.ts";
import { bold, line, type Theme } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";

export interface PanelRow extends SelectItem {
	modified?: number;
	match?: SessionSearchHit;
	reference?(): void;
	run(): void;
}

interface SessionSearch {
	cancel(): void;
	hits: Map<string, SessionSearchHit>;
	matchTitle: SearchMatcher;
	status: { progress: string } | { error: string } | undefined;
}

export class SessionList {
	history: SessionInfo[] = [];
	activity: SessionActivity[] = [];
	private search: SessionSearch | undefined;

	constructor(private ui: Workbench, private changed: () => void) {}

	get status() { return this.search?.status; }

	filter(query: string | undefined, workspaces?: string[] | null) {
		const cwd = this.ui.session?.cwd;
		if (!cwd || workspaces && !workspaces.includes(cwd)) return false;
		this.search?.cancel();
		this.search = undefined;
		if (!query) return false;
		const search: SessionSearch = {
			hits: new Map(),
			matchTitle: compileSearchTerms(query),
			status: { progress: "搜索中…" },
			cancel: searchSessions(cwd, query, {
				query: this.ui.requests.global.query,
				cancel: id => this.ui.requests.global.dispatch({ action: "cancelSessionSearch", id }).catch(this.ui.error),
				page: ({ hits, scanned, total, done }) => {
					for (const hit of hits) search.hits.set(hit.path, hit);
					search.status = done ? undefined : { progress: `搜索中 ${scanned}/${total}` };
					this.changed();
				},
				error: message => {
					search.status = { error: line(message) };
					this.changed();
				},
			}),
		};
		this.search = search;
		return true;
	}

	rows(query: string | undefined) {
		const { history, activity, search, ui } = this;
		const { accent, good, muted, warning } = ui.theme;
		const items = ui.session ? sessionList(ui.session.cwd, history, activity, ui.session.id) : [];
		const titles: PanelRow[] = [], messages: PanelRow[] = [];
		// 未打开搜索框时显示新建入口，搜索框为空时仅显示已有会话。
		if (query === undefined) titles.push({ value: "new", label: accent("+") + " 新建会话", run: () => ui.navigate({ action: "new" }) });
		for (const item of items) {
			const title = line(item.title).trim();
			const excerpt = search?.matchTitle([title]);
			const match: SessionSearchHit | undefined = excerpt ? { path: item.key, source: "title", excerpt } : search?.hits.get(item.key);
			if (search && !match) continue;
			const state = item.activity?.state;
			const icon = state === "waiting" ? warning("!") : state === "running" ? good("●") : item.selected ? accent("●") : muted("·");
			const rows = match && match.source !== "title" ? messages : titles;
			rows.push({
				value: item.key, modified: Date.parse(item.modified), ...(match && { match }),
				label: icon + " " + (item.selected ? accent(bold(title)) : title),
				run: () => ui.navigate({ action: "openSession", ...item.target }),
			});
		}
		return titles.concat(messages);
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

export function panelLabel(item: PanelRow, width: number, theme: Theme) {
	const { label, match, modified } = item;
	if (match) {
		const prefix = match.source === "title" ? sliceByColumn(label, 0, 2, true)
			: truncateToWidth(label, Math.floor(width * 0.4), "…") + theme.muted(match.source === "user" ? "  你 " : "  助手 ");
		return prefix + excerptText(match.excerpt, width - visibleWidth(prefix), theme);
	}
	if (width < 20 || modified === undefined) return truncateToWidth(label, width, "…");
	const time = age(modified);
	return truncateToWidth(label, width - visibleWidth(time) - 2, "…", true) + "  " + theme.muted(time);
}
