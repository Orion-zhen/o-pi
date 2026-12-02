import { useState, useSyncExternalStore } from "react";
import type { GuiSessionActivity, GuiSessionInfo, GuiWorkspaceInfo } from "../../shared/protocol/state.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import { SessionViews } from "@/features/sessions/session-views.ts";

import type { SessionState } from "@/features/sessions/session-state.ts";

interface HostState {
	remoteProtocols: Extract<GuiEvent, { type: "remoteProtocols" }>["value"];
	startupError: string | null;
	selection: SessionState | null;
	activities: GuiSessionActivity[];
	sessions: GuiSessionInfo[] | undefined;
	workspaceRoot: string;
	workspaces: GuiWorkspaceInfo[];
}

/** 在事件入口确定归属，下游只读取当前会话的数据。 */
class HostStore {
	readonly views = new SessionViews();
	private state: HostState = { startupError: null, selection: null, activities: [], sessions: undefined, workspaceRoot: "", workspaces: [], remoteProtocols: [] };
	private listeners = new Set<() => void>();
	read = () => this.state;
	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	receive = (event: GuiEvent) => {
		const state = this.state;
		const selected = state.selection;
		switch (event.type) {
			case "startupError": this.state = { ...state, startupError: event.message }; break;
			case "selected":
				this.state = { ...state, selection: event.session ? {
					state: "loading", target: event.session, view: this.views.open(event.session, event.draftFrom), snapshot: null,
					dialogs: [], notices: [], stats: undefined, telemetry: undefined,
				} : null };
				break;
			case "offlineHistory":
				if (!selected || selected.target.id !== event.value.sessionId) return;
				this.state = { ...state, selection: { ...selected, state: "offline", snapshot: event.value } };
				break;
			case "snapshot":
				if (!selected || event.value !== null && event.value.sessionId !== selected.target.id) return;
				this.state = { ...state, selection: event.value
					? { ...selected, state: "ready", snapshot: event.value }
					: { ...selected, state: "loading", snapshot: null } };
				break;
			case "sessionStats":
			case "telemetry":
				if (!selected || event.sessionId !== selected.target.id) return;
				this.state = { ...state, selection: event.type === "sessionStats" ? { ...selected, stats: event.value } : { ...selected, telemetry: event.value } };
				break;
			case "dialogs":
			case "notices":
				if (!selected) return;
				this.state = { ...state, selection: event.type === "dialogs" ? { ...selected, dialogs: event.value } : { ...selected, notices: event.value } };
				break;
			case "activity": this.state = { ...state, activities: event.value }; break;
			case "sessions": this.state = { ...state, sessions: event.value }; break;
			case "workspaceRoot": this.state = { ...state, startupError: null, workspaceRoot: event.path }; break;
			case "remoteProtocols": this.state = { ...state, remoteProtocols: event.value }; break;
			case "workspaces": this.state = { ...state, workspaces: event.value }; break;
			case "sessionsDeleted": {
				const ids = new Set(event.ids), paths = new Set(event.paths);
				this.state = { ...state,
					activities: state.activities.filter((item) => !ids.has(item.sessionId)),
					sessions: state.sessions?.filter((item) => !paths.has(item.path)),
					selection: selected && (ids.has(selected.target.id) || paths.has(selected.target.path)) ? null : selected,
				};
				break;
			}
			default: return;
		}
		for (const listener of this.listeners) listener();
	};
}

export function useHostState() {
	const [store] = useState(() => new HostStore());
	const state = useSyncExternalStore(store.subscribe, store.read);
	return { host: state, receive: store.receive, views: store.views, current: store.read };
}
