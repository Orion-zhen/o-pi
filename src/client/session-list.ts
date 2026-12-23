import type { SessionActivity, SessionTarget } from "../protocol/session-snapshot.ts";
import type { SessionInfo } from "../harness/session/history/types.ts";

export interface SessionListItem<T extends SessionActivity> {
	key: string;
	target: SessionTarget;
	path: string | null;
	title: string;
	modified: string;
	selected: boolean;
	activity: T | undefined;
}

/** 登记只提供身份和活动信息，不表示执行资源已经加载。 */
export function sessionList<T extends SessionActivity>(cwd: string, history: SessionInfo[], activity: T[], selectedId: string | null): SessionListItem<T>[] {
	const rows = new Map<string, SessionListItem<T>>();
	for (const item of history) {
		if (item.cwd !== cwd) continue;
		const { path, title, modified } = item;
		rows.set(path, { key: path, target: { path }, path, title, modified, selected: false, activity: undefined });
	}
	for (const item of activity) {
		if (item.cwd !== cwd) continue;
		const key = item.path ?? item.sessionId;
		const record = rows.get(key);
		if (item.path && !record && item.state === "idle") continue;
		rows.set(key, {
			key, target: { id: item.sessionId }, path: item.path,
			title: record?.title ?? (item.title || "新会话"),
			modified: record?.modified ?? item.modified,
			selected: item.sessionId === selectedId, activity: item,
		});
	}
	return [...rows.values()].sort((a, b) => b.modified.localeCompare(a.modified));
}
