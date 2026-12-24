import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { useEditor } from "./use-editor.ts";
import { useSessionCommands } from "./use-session-commands.ts";
import { notificationSessionLabel } from "../../shared/notification.ts";
import { isRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import { useWorkbench } from "@/features/workspace/use-workbench.ts";
import { useLayout } from "./use-layout.ts";
import { useWorkspaceLayout } from "./use-workspace-layout.ts";
import { useHostState } from "./use-host-state.ts";
import { useConnection } from "@/connection/use-connection.ts";
import { directoryPicker } from "@/connection/directory.ts";
import { useGuiConfig } from "@/features/preferences/use-gui-config.ts";
import { useInspector } from "./use-inspector.ts";
import { usePanels } from "./use-panels.ts";
import { isTouchInput } from "@/ui/input-mode.ts";
import type { DesktopCommand } from "../../shared/protocol/desktop.ts";
import { useNotifications } from "@/ui/notifications.tsx";

export function useGui() {
	const notifications = useNotifications();
	const setError = notifications.reportError;
	const { host, receive, views, markRead } = useHostState(notifications);
	const { activity } = host;
	const workspaceLayout = useWorkspaceLayout();
	const link = useConnection(event => {
		const currentId = receive(event, inspector.report);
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
			case "feedback": notifications.notify(event.message, event.tone); break;
			case "guiConfig": config.accept(event.value); break;
			case "editor":
				views.writeDraft(event.sessionId, event.text, event.mode, event.images);
				if (currentId === event.sessionId && !isTouchInput()) editor.input.current?.focus();
				break;
		}
	});
	// 引擎重启会先打开手机存储。恢复目标会话前保留原界面，但不遮挡项目信任对话框。
	const [previous, setPrevious] = useState<typeof host.selection>(null);
	if (window.opiEngine && !link.connected && !previous && host.selection?.snapshot) setPrevious(host.selection);
	if (previous && link.connected && host.selection?.state !== "loading") setPrevious(null);
	const selection = host.selection?.dialogs.length ? host.selection : previous ?? host.selection;
	const connected = link.connected && !previous;
	const connection = { ...link, connected, reconnecting: !!window.opiEngine && !connected };
	const { global: { dispatch: globalSend, query: globalQuery }, workspace: { query: workspaceQuery } } = connection;
	const selectedId = selection?.target.id ?? null;
	const editor = useEditor(selection?.view, views, setError);
	const panels = usePanels(selectedId);
	const { session, auth } = useSessionCommands(connection, selection, panels.closePanel);
	const desktopCommand = useEffectEvent((command: DesktopCommand) => {
		if (command === "settings") panels.setPanel({ kind: "settings" });
		if (command === "new" && connected && session) void session.send({ action: "new" }).catch(setError);
	});
	useEffect(() => window.opi?.onCommand(desktopCommand), []);
	const config = useGuiConfig(connected, globalQuery, setError);
	const layout = useLayout(setError);
	const [picker] = useState(directoryPicker);
	const snapshot = selection?.state === "ready" ? selection.snapshot : null;
	const cwd = selection?.target.cwd ?? "";
	const workspaceMissing = selection?.state === "offline" || host.workspaces.some(workspace => workspace.path === cwd && workspace.exists === false);
	const canRead = connected && !!cwd && !workspaceMissing && (!isRemoteLocation(cwd) || snapshot?.remoteDisconnected === false);
	const running = activity.some(item => item.cwd === cwd && item.state !== "idle");
	const workbench = useWorkbench(cwd, canRead, running, workspaceQuery);
	const inspector = useInspector(selection, workbench, workspaceLayout.columns === "wide", connected, globalSend, setError);
	const referenceFile = useCallback((path: string) => {
		const added = editor.referenceFile(path);
		if (added) inspector.dismissOverlay();
		return added;
	}, [editor.referenceFile, inspector.dismissOverlay]);
	const canCopySession = activity.some(item => item.sessionId === selectedId && item.path !== null);
	const canSubmit = connected && snapshot?.canSubmit === true;
	const canChangeSession = connected && snapshot?.canChangeSession === true;
	const { openReport, usageLoading } = panels;
	const query = session?.query;
	const openUsage = useCallback((mobile: boolean) => {
		if (query && canSubmit && !usageLoading) void openReport(query, "usage", mobile).catch(setError);
	}, [canSubmit, query, usageLoading, openReport, setError]);
	const navigation = {
		cwd, workspaceMissing, activity, selectedId, sessions: host.sessions, historyRevision: host.historyRevision,
		connected, canSubmit, canChangeSession, usageLoading, openUsage, workbench, layout, openFile: inspector.openFile,
		referenceFile, sessionAction: session?.send, globalSend, globalQuery, workspaceQuery, setPanel: panels.setPanel, setError,
		directoryPicker: picker, workspaceRoot: host.workspaceRoot, workspaces: host.workspaces, remoteProtocols: host.remoteProtocols,
	};
	return {
		session, startupError: host.startupError, navigation, panels, inspector,
		editor, connection, auth, config, notifications, markRead, workspaceLayout, canCopySession,
	};
}

export type SidebarView = ReturnType<typeof useGui>["navigation"];
