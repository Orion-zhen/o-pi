import { useRef, useState } from "react";
import type { SessionActivity, WorkspaceInfo } from "../../../protocol/session-snapshot.ts";
import type { SessionInfo } from "../../../harness/session/history/types.ts";
import type { ReportKind } from "../../../protocol/actions.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import { SessionViews } from "@/features/sessions/session-views.ts";
import type { SessionState } from "@/features/sessions/session-state.ts";

export function useHostState() {
	const [views] = useState(() => new SessionViews());
	const [startupError, setStartupError] = useState<string | null>(null);
	const [workspaceRoot, setWorkspaceRoot] = useState("");
	const [remoteProtocols, setRemoteProtocols] = useState<Extract<ClientEvent, { type: "remoteProtocols" }>["value"]>([]);
	const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
	const [activities, setActivities] = useState<SessionActivity[]>([]);
	const [sessions, setSessions] = useState<SessionInfo[]>();
	const [selection, setSelection] = useState<SessionState | null>(null);
	// 同一帧可先切换会话再到达多条事件，不能等 React 重新渲染后才更新归属。
	const current = useRef(selection);
	function select(next: SessionState | null) {
		current.current = next;
		setSelection(next);
	}
	function receive(event: ClientEvent, report: ReportKind | undefined) {
		const selected = current.current;
		switch (event.type) {
			case "startupError": setStartupError(event.message); break;
			case "workspaceRoot": setStartupError(null); setWorkspaceRoot(event.path); break;
			case "activity": setActivities(event.value); break;
			case "sessions": setSessions(event.value); break;
			case "remoteProtocols": setRemoteProtocols(event.value); break;
			case "workspaces": setWorkspaces(event.value); break;
			case "selected":
				select(event.session ? {
					state: "loading", target: event.session, view: views.open(event.session, event.draftFrom), snapshot: null,
					dialogs: [], notices: [], stats: undefined, telemetry: undefined,
				} : null);
				break;
			case "sessionsDeleted": {
				const ids = new Set(event.ids), paths = new Set(event.paths);
				setActivities(items => items.filter(item => !ids.has(item.sessionId)));
				setSessions(items => items?.filter(item => !paths.has(item.path)));
				if (selected && (ids.has(selected.target.id) || paths.has(selected.target.path))) select(null);
				break;
			}
			default: {
				const next = selected && updateSession(selected, event, report);
				if (next) select(next);
			}
		}
		return current.current?.target.id;
	}
	const host = { startupError, workspaceRoot, remoteProtocols, workspaces, activities, sessions, selection };
	return { host, views, receive };
}

function updateSession(session: SessionState, event: ClientEvent, report: ReportKind | undefined): SessionState | undefined {
	const { id } = session.target;
	switch (event.type) {
		case "offlineHistory":
			if (event.value.sessionId === id) return { ...session, state: "offline", snapshot: event.value };
			break;
		case "snapshot":
			if (!event.value) return { ...session, state: "loading", snapshot: null };
			if (event.value.sessionId === id) return { ...session, state: "ready", snapshot: event.value };
			break;
		case "sessionStats": if (event.type === report && event.sessionId === id) return { ...session, stats: event.value }; break;
		case "telemetry": if (event.type === report && event.sessionId === id) return { ...session, telemetry: event.value }; break;
		case "dialogs": return { ...session, dialogs: event.value };
		case "notices": return { ...session, notices: event.value };
	}
}
