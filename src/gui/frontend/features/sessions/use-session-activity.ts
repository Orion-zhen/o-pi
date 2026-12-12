import { useCallback, useMemo, useRef, useState } from "react";
import { isRecord } from "../../../../harness/platform/record.ts";
import type { SessionActivity } from "../../../../harness/runtime/presentation/protocol/state.ts";
import type { SessionListItem } from "../../../../harness/runtime/presentation/session-list.ts";

export type SessionReadState = SessionActivity & { unread: boolean };
export type SessionRow = SessionListItem<SessionReadState>;
export type ActivityState = "running" | "waiting" | "unread" | "idle";

export const activityLabels = { idle: undefined, waiting: "等待审批", running: "运行中", unread: "有未读结果" };
const priority: Record<ActivityState, number> = { idle: 0, unread: 1, running: 2, waiting: 3 };

export function activityState(item: SessionReadState | undefined): ActivityState {
	if (!item) return "idle";
	if (item.state === "waiting") return "waiting";
	if (item.state !== "idle") return "running";
	return item.unread ? "unread" : "idle";
}

export function workspaceActivities(items: SessionReadState[]): Map<string, ActivityState> {
	const states = new Map<string, ActivityState>();
	for (const item of items) {
		const state = activityState(item);
		const previous = states.get(item.cwd);
		if (previous === undefined || priority[state] > priority[previous]) states.set(item.cwd, state);
	}
	return states;
}

function readSeen(): Record<string, number> {
	let value: unknown;
	try { value = JSON.parse(sessionStorage.getItem("opi.read") ?? "{}"); }
	catch { return {}; }
	if (!isRecord(value)) return {};
	return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
}

export function useSessionActivity(items: SessionActivity[], reportError: (message: string) => void) {
	const [seen, setSeen] = useState(readSeen);
	const seenRef = useRef(seen);
	const saveSeen = useCallback((next: Record<string, number>) => {
		seenRef.current = next;
		setSeen(next);
		try { sessionStorage.setItem("opi.read", JSON.stringify(next)); }
		catch (error) { reportError(`已读记录保存失败: ${String(error)}`); }
	}, [reportError]);
	const markRead = useCallback((sessionId: string, completedAt: number) => {
		if (!completedAt || (seenRef.current[sessionId] ?? 0) >= completedAt) return;
		saveSeen({ ...seenRef.current, [sessionId]: completedAt });
		window.opi?.markRead(sessionId, completedAt);
	}, [saveSeen]);
	const activity = useMemo(() => items.map((item): SessionReadState => ({ ...item, unread: item.completedAt > (seen[item.sessionId] ?? 0) })), [items, seen]);
	const forget = useCallback((ids: string[]) => {
		const removed = new Set(ids);
		saveSeen(Object.fromEntries(Object.entries(seenRef.current).filter(([id]) => !removed.has(id))));
	}, [saveSeen]);
	return { activity, markRead, forget };
}
