import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useEditor } from "./use-editor.ts";
import { useSessionCommands } from "./use-session-commands.ts";
import type { GlobalQuery, Query, WorkspaceQuery } from "../../shared/protocol/queries.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";
import { notificationSessionLabel } from "../../shared/notification.ts";
import { isRemoteLocation } from "../../../harness/remote-workspaces/connections/target.ts";
import { useWorkbench } from "@/features/workspace/use-workbench.ts";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";
import { useLayout } from "./use-layout.ts";
import { useSessionActivity } from "@/features/sessions/use-session-activity.ts";
import { sessionList } from "@/features/sessions/session-list.ts";
import { useSessionSearch } from "@/features/sessions/use-session-search.ts";
import { useHostState } from "./use-host-state.ts";
import { useConnection } from "@/connection/use-connection.ts";
import { useGuiConfig } from "@/features/preferences/use-gui-config.ts";
import { useStartupChangelog } from "./welcome/use-startup-changelog.ts";
import { usePanels } from "./use-panels.ts";
import { isTouchInput } from "@/ui/input-mode.ts";
import type { SidebarView } from "./controls.ts";
import type { DesktopCommand } from "../../shared/protocol/desktop.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import { useNotifications } from "@/ui/notifications.tsx";

/** 连接功能区域。草稿由编辑器订阅，宿主事件不持有本地交互状态。 */
export function useGui() {
	const { host, receive, views, current } = useHostState();
	const session = host.selection;
	const selectedId = session?.target.id ?? null;
	const view = session?.view;
	const notifications = useNotifications();
	const setError = notifications.reportError;
	const editor = useEditor(view, views, setError);
	const panels = usePanels(selectedId);
	const { activity, markRead: recordRead, forget } = useSessionActivity(host.activities, setError);
	const markRead = useCallback((id: string, completedAt: number) => { if (views.get(id)) recordRead(id, completedAt); }, [views, recordRead]);
	const connection = useConnection((event: GuiEvent) => {
		receive(event);
		auth.receive(event);
		switch (event.type) {
			case "sessionAttention": {
				const attention = event.value;
				if (current().selection?.target.id === attention.sessionId) break;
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
			case "sessionTab": panels.selectTab(event.tab); panels.setSessionPanelOpen(true); break;
			case "editor":
				views.writeText(event.sessionId, event.text, event.mode);
				if (current().selection?.target.id === event.sessionId && !isTouchInput()) editor.input.current?.focus();
				break;
		}
	});
	const { connected, send: dispatch, query: readQuery } = connection;
	const globalSend = useCallback<GlobalSend>((action) => dispatch(action, null), [dispatch]);
	const { commands, auth } = useSessionCommands(connection, selectedId, panels.closePanel);
	const send = commands?.send;
	const boundSession = useMemo(() => session && commands && { ...session, ...commands }, [session, commands]);
	const desktopCommand = useEffectEvent((command: DesktopCommand) => {
		if (command === "settings") panels.setPanel({ kind: "settings" });
		if (command === "new" && connected && send) void send({ action: "new" }).catch(setError);
	});
	useEffect(() => window.opi?.onCommand(desktopCommand), []);
	const globalQuery = useCallback<Query<GlobalQuery | WorkspaceQuery>>((request) => readQuery(request, null), [readQuery]);
	const config = useGuiConfig(connected, globalQuery, setError);
	const versionChecked = useRef(false);
	const { notify } = notifications;
	useEffect(() => {
		if (!connected || versionChecked.current) return;
		versionChecked.current = true;
		void globalQuery({ query: "availableVersion" }).then((version) => {
			if (version) notify(`opi v${version} 可用`, "info");
		}).catch(setError);
	}, [connected, globalQuery, notify, setError]);
	const observe = useEffectEvent(() => {
		void globalSend({ action: "observe", visible: document.visibilityState === "visible" }).catch((error: unknown) => setError(String(error)));
	});
	useEffect(() => {
		if (!connected) return;
		observe();
		document.addEventListener("visibilitychange", observe);
		return () => document.removeEventListener("visibilitychange", observe);
	}, [connected, globalSend]);
	const [sessionsLoading, setSessionsLoading] = useState(false);
	const allSessions = panels.panel?.kind === "sessions";
	const refreshSessions = useCallback(async () => {
		setSessionsLoading(true);
		try { await globalSend({ action: "sessions", all: allSessions }); }
		catch (error) { setError(String(error)); }
		finally { setSessionsLoading(false); }
	}, [globalSend, allSessions, setError]);
	useEffect(() => { if (connected) void refreshSessions(); }, [connected, refreshSessions]);
	useWindowRefresh(connected, refreshSessions);
	const snapshot = session?.state === "ready" ? session.snapshot : null;
	useStartupChangelog(connected, snapshot, selectedId, globalQuery, globalSend, notify, setError);
	const cwd = session?.target.cwd ?? "";
	const workspaceMissing = session?.state === "offline" || host.workspaces.some((workspace) => workspace.path === cwd && workspace.exists === false);
	const canCopySession = activity.some((item) => item.sessionId === selectedId && item.path !== null);
	const layout = useLayout(setError);
	const sessionSearch = useSessionSearch(cwd, connected, globalQuery, globalSend, setError);
	const workbench = useWorkbench(cwd, connected && Boolean(cwd) && !workspaceMissing && (!isRemoteLocation(cwd) || Boolean(snapshot && !snapshot.remoteDisconnected)), activity.some((item) => item.cwd === cwd && item.state !== "idle"), globalQuery);
	const openFile = useCallback((path: string) => { workbench.openFile(path); panels.selectTab("file"); panels.setSessionPanelOpen(true); }, [workbench.openFile, panels.selectTab]);
	const { referenceFile } = editor;
	const canSubmit = connected && snapshot?.canSubmit === true;
	const canChangeSession = connected && snapshot?.canChangeSession === true;
	const [usageLoading, setUsageLoading] = useState(false);
	const usagePending = useRef(false);
	const openUsage = useCallback(async (mobile: boolean) => {
		if (!send || !canSubmit || usagePending.current) return;
		usagePending.current = true;
		setUsageLoading(true);
		if (mobile) panels.setPanel({ kind: "usage", value: "loading" });
		try { await send({ action: "view", view: "usage" }); }
		catch (error) {
			panels.setPanel((panel) => panel?.kind === "usage" && panel.value === "loading" ? undefined : panel);
			setError(error);
		} finally {
			usagePending.current = false;
			setUsageLoading(false);
		}
	}, [canSubmit, send, panels.setPanel, setError]);
	const sessionRows = useMemo(() => sessionList(host.sessions ?? [], activity, selectedId), [host.sessions, activity, selectedId]);
	const navigation = useMemo<SidebarView>(() => ({
		cwd, workspaceMissing, activity, sessionRows, sessions: host.sessions, sessionsLoading, refreshSessions, connected, canSubmit, canChangeSession, usageLoading, openUsage,
		workbench, sessionSearch, layout, openFile, referenceFile, sessionAction: send, globalSend, globalQuery, setPanel: panels.setPanel, workspaceRoot: host.workspaceRoot, workspaces: host.workspaces, remoteProtocols: host.remoteProtocols, setError,
	}), [cwd, workspaceMissing, activity, sessionRows, host.sessions, sessionsLoading, refreshSessions, connected, canSubmit, canChangeSession, usageLoading, openUsage,
		workbench, sessionSearch, layout, openFile, referenceFile, send, globalSend, globalQuery, panels.setPanel, host.workspaceRoot, host.workspaces, host.remoteProtocols, setError]);
	return {
		session: boundSession, startupError: host.startupError, navigation, panels,
		editor: { input: editor.input, views, setDraft: editor.setDraft, referenceVersion: editor.referenceVersion },
		connection: { connected, status: connection.status, reconnect: connection.reconnect, navigating: connection.navigating },
		auth: { auth: auth.auth, authUrl: auth.authUrl, deviceCode: auth.deviceCode, error: auth.error, setError: auth.setError },
		config,
		notifications, markRead, canCopySession,
	};
}
