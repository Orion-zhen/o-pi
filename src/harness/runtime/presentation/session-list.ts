import type { SessionInfo, SessionActivity, SessionTarget } from "./protocol/state.ts";
import type { GlobalQuery, Query } from "./protocol/queries.ts";
import type { SessionSearchPage } from "./session-search.ts";

export interface SessionListItem<T extends SessionActivity> {
	key: string;
	target: SessionTarget;
	path: string | null;
	cwd: string;
	title: string;
	modified: string;
	selected: boolean;
	activity: T | undefined;
}

/** 登记只提供身份和活动信息，不表示执行资源已经加载。 */
export function sessionList<T extends SessionActivity>(history: SessionInfo[], activity: T[], selectedId: string | null): SessionListItem<T>[] {
	const rows = new Map<string, SessionListItem<T>>();
	for (const item of history) rows.set(item.path, {
		...item, key: item.path, target: { path: item.path }, selected: false, activity: undefined,
	});
	for (const item of activity) {
		const key = item.path ?? item.sessionId;
		const record = rows.get(key);
		if (item.path && !record && item.state === "idle") continue;
		rows.set(key, {
			key, target: { id: item.sessionId }, path: item.path, cwd: item.cwd,
			title: record?.title || item.title || "新会话",
			modified: record?.modified ?? item.modified,
			selected: item.sessionId === selectedId, activity: item,
		});
	}
	return [...rows.values()].sort((a, b) => b.modified.localeCompare(a.modified));
}

let searchSequence = 0;

/** 每个客户端独立管理任务，在请求发出前分配标识，以便首批返回前也能取消。 */
export function searchSessions(cwd: string, text: string, client: {
	query: Query<Extract<GlobalQuery, { query: "searchSessions" | "continueSessionSearch" }>>;
	cancel(id: number): void;
	page(value: SessionSearchPage): void;
	error(message: string): void;
}) {
	const id = ++searchSequence;
	let active = false;
	const timer = setTimeout(async () => {
		active = true;
		try {
			let page = await client.query({ query: "searchSessions", id, cwd, text });
			while (active) {
				active = !page.done;
				client.page(page);
				if (!active) return;
				page = await client.query({ query: "continueSessionSearch", id });
			}
		} catch (error) {
			if (!active) return;
			cancel();
			client.error(error instanceof Error ? error.message : String(error));
		}
	}, 250);
	function cancel() {
		clearTimeout(timer);
		if (!active) return;
		active = false;
		client.cancel(id);
	}
	return cancel;
}
