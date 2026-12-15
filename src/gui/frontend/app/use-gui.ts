import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { useEditor } from "./use-editor.ts";
import { useSessionCommands } from "./use-session-commands.ts";
import type { GlobalQuery, Query, WorkspaceQuery } from "../../../protocol/queries.ts";
import type { ClientEvent } from "../../../protocol/events.ts";
import { notificationSessionLabel } from "../../shared/notification.ts";
import { isRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import { useWorkbench } from "@/features/workspace/use-workbench.ts";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";
import { useLayout } from "./use-layout.ts";
import { useSessionActivity } from "@/features/sessions/use-session-activity.ts";
import { sessionList } from "../../../client/session-list.ts";
import { useSessionSearch } from "@/features/sessions/use-session-search.ts";
import { useHostState } from "./use-host-state.ts";
import { useConnection } from "@/connection/use-connection.ts";
import { useGuiConfig } from "@/features/preferences/use-gui-config.ts";
import { inspectorTab, usePanels } from "./use-panels.ts";
import { isTouchInput } from "@/ui/input-mode.ts";
import { useOperation } from "@/connection/use-operation.ts";
import type { DesktopCommand } from "../../shared/protocol/desktop.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import { useNotifications } from "@/ui/notifications.tsx";

/** 连接功能区域。草稿由编辑器订阅，宿主事件不持有本地交互状态。 */
export function useGui() {
	const { host, receive, views } = useHostState();
	const session = host.selection;
	const selectedId = session?.target.id ?? null;
	const notifications = useNotifications();
	const setError = notifications.reportError;
	const editor = useEditor(session?.view, views, setError);
	const panels = usePanels(selectedId);
	const { activity, markRead: recordRead, forget } = useSessionActivity(host.activities, setError);
	const markRead = useCallback((id: string, completedAt: number) => { if (views.get(id)) recordRead(id, completedAt); }, [views, recordRead]);
	const connection = useConnection((event: ClientEvent) => {
		const currentId = receive(event, report);
		auth.receive(event);
		switch (event.type) {
			case "sessionAttention": {
				const attention = event.value;
				if (currentId === attention.sessionId) break;
				const label = `「${notificationSessionLabel(attention)}」`;
				notifications.notify(attention.kind === "approval" ? `${label}需要审批：${attention.toolName}` : `${label}已完成`, attention.kind === "approval" ? "warning" : "success", {
					session: { id: attention.sessionId, open: () => { void globalSend({ action: "openSession", id: attention.sessionId }).catch(setError); } },
				});
				break;
			}
			case "selected":
				if (event.session) notifications.dismissSessions([event.session.id]);
				break;
			case "sessionsDeleted": {
				const ids = views.remove(event);
				forget(ids);
				notifications.dismissSessions(ids);
				break;
			}
			case "historyInvalidated": sessionSearch.invalidate(event.workspaces); break;
			case "feedback": notifications.notify(event.message, event.tone); break;
			case "guiConfig": config.accept(event.value); break;
			case "panel": panels.setPanel(event.panel); break;
			case "editor":
				views.writeDraft(event.sessionId, event.text, event.mode, event.images);
				if (currentId === event.sessionId && !isTouchInput()) editor.input.current?.focus();
				break;
		}
	});
	const { connected, send: dispatch, query: readQuery } = connection;
	const globalSend = useCallback<GlobalSend>((action) => dispatch(action, null), [dispatch]);
	const { session: boundSession, auth } = useSessionCommands(connection, session, panels.closePanel);
	const send = boundSession?.send;
	const desktopCommand = useEffectEvent((command: DesktopCommand) => {
		if (command === "settings") panels.setPanel({ kind: "settings" });
		if (command === "new" && connected && send) void send({ action: "new" }).catch(setError);
	});
	useEffect(() => window.opi?.onCommand(desktopCommand), []);
	const globalQuery = useCallback<Query<GlobalQuery | WorkspaceQuery>>((request) => readQuery(request, null), [readQuery]);
	const config = useGuiConfig(connected, globalQuery, setError);
	const [sessionsLoading, setSessionsLoading] = useState(false);
	const refreshSessions = useCallback(async (force = false) => {
		setSessionsLoading(true);
		try { await globalSend({ action: "sessions", ...(force && { force }) }); }
		catch (error) { setError(String(error)); }
		finally { setSessionsLoading(false); }
	}, [globalSend, setError]);
	useWindowRefresh(connected, refreshSessions);
	const snapshot = session?.state === "ready" ? session.snapshot : null;
	const cwd = session?.target.cwd ?? "";
	const workspaceMissing = session?.state === "offline" || host.workspaces.some((workspace) => workspace.path === cwd && workspace.exists === false);
	const canCopySession = activity.some((item) => item.sessionId === selectedId && item.path !== null);
	const layout = useLayout(setError);
	const sessionSearch = useSessionSearch(cwd, connected, globalQuery, globalSend, setError);
	const workbench = useWorkbench(cwd, connected && Boolean(cwd) && !workspaceMissing && (!isRemoteLocation(cwd) || Boolean(snapshot && !snapshot.remoteDisconnected)), activity.some((item) => item.cwd === cwd && item.state !== "idle"), globalQuery);
	const tab = panels.sessionPanelOpen && snapshot && inspectorTab(panels, false, Boolean(workbench.preview));
	const report = tab === "stats" ? "sessionStats" : tab === "telemetry" ? "telemetry" : undefined;
	useEffect(() => {
		if (!connected) return;
		const observe = () => {
			const visible = document.visibilityState === "visible";
			void globalSend({ action: "observe", visible, ...(visible && report && { report }) }).catch(setError);
		};
		observe();
		document.addEventListener("visibilitychange", observe);
		return () => document.removeEventListener("visibilitychange", observe);
	}, [connected, globalSend, report, setError]);
	const openFile = useCallback((path: string) => { workbench.openFile(path); panels.selectTab("file"); panels.setSessionPanelOpen(true); }, [workbench.openFile, panels.selectTab]);
	const { referenceFile } = editor;
	const canSubmit = connected && snapshot?.canSubmit === true;
	const canChangeSession = connected && snapshot?.canChangeSession === true;
	const { run: openUsage, pending: usageLoading } = useOperation(useCallback(async (mobile: boolean) => {
		if (!send || !canSubmit) return;
		if (mobile) panels.setPanel({ kind: "usage", value: "loading" });
		try { await send({ action: "view", view: "usage" }); }
		catch (error) {
			panels.setPanel((panel) => panel?.kind === "usage" && panel.value === "loading" ? undefined : panel);
			setError(error);
		}
	}, [canSubmit, send, panels.setPanel, setError]));
	const sessionRows = useMemo(() => sessionList(host.sessions ?? [], activity, selectedId), [host.sessions, activity, selectedId]);
	const history = useMemo(() => ({
		cwd, sessionRows, sessions: host.sessions, sessionsLoading, refreshSessions: () => refreshSessions(true), send: globalSend, connected,
	}), [cwd, sessionRows, host.sessions, sessionsLoading, refreshSessions, globalSend, connected]);
	const navigation = useMemo(() => ({
		cwd, workspaceMissing, activity, history, connected, canSubmit, canChangeSession, usageLoading, openUsage,
		workbench, sessionSearch, layout, openFile, referenceFile, sessionAction: send, globalSend, globalQuery, setPanel: panels.setPanel, workspaceRoot: host.workspaceRoot, workspaces: host.workspaces, remoteProtocols: host.remoteProtocols, setError,
	}), [cwd, workspaceMissing, activity, history, connected, canSubmit, canChangeSession, usageLoading, openUsage,
		workbench, sessionSearch, layout, openFile, referenceFile, send, globalSend, globalQuery, panels.setPanel, host.workspaceRoot, host.workspaces, host.remoteProtocols, setError]);
	return {
		session: boundSession, startupError: host.startupError, navigation, panels,
		editor, connection, auth, config, notifications, markRead, canCopySession,
	};
}

export type SidebarView = ReturnType<typeof useGui>["navigation"];
