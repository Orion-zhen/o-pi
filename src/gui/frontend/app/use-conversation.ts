import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import type { SessionSnapshot } from "../../../protocol/session-snapshot.ts";
import { connectionLabels } from "@/connection/connection.ts";
import { locateTranscript } from "../../../client/chat/locate.ts";
import type { useGui } from "./use-gui.ts";

type Gui = ReturnType<typeof useGui>;
type Location = { sessionId: string; entryId: string };
export type ConversationContent = ReturnType<typeof useConversationContent>;

function useConversationContent({ connection, session, startupError, navigation }: Gui, location: Location | undefined) {
	const waiting = (!connection.connected && !connection.reconnecting) || connection.navigating;
	const visible = waiting && session?.state === "ready" ? null : session;
	const history = visible?.snapshot;
	const target = location && location.sessionId === history?.sessionId ? location.entryId : undefined;
	const located = useMemo(() => history && locateTranscript(history, target), [history?.entries, history?.contextEntryIds, target]);
	if (visible && visible.state !== "loading" && located) return { ...visible, located, entryId: target };
	const empty = !waiting && !session;
	const error = empty ? startupError : null;
	const chooseWorkspace = empty && navigation.workspaceRoot !== "";
	return { state: "placeholder" as const, snapshot: null, view: visible?.view, entryId: target, located: null,
		loading: visible?.state === "loading" ? visible : null, error, label: chooseWorkspace ? "选择工作区" : "正在加载", spinning: !chooseWorkspace };
}

export function useConversation(gui: Gui) {
	const { session, navigation, inspector, panels, workspaceLayout, markRead } = gui;
	const [location, setLocation] = useState<Location>();
	const content = useConversationContent(gui, location);
	const sessionId = content.snapshot?.sessionId;
	const transcript = useTranscriptScroll(sessionId, content.view);
	const clearLocation = useCallback(() => setLocation(undefined), []);
	useEffect(clearLocation, [session?.target.id, clearLocation]);
	const locate = useCallback((entryId: string) => {
		inspector.dismissOverlay();
		if (sessionId) setLocation({ sessionId, entryId });
	}, [sessionId, inspector.dismissOverlay]);
	useLayoutEffect(() => {
		transcript.restorePosition();
		if (content.entryId) transcript.toEntry(content.entryId);
	}, [location, sessionId]);

	const running = content.state === "ready" && content.snapshot.running;
	const obscured = !!(session?.dialogs.length || inspector.overlay || workspaceLayout.drawer || panels.panel);
	const preview = content.located?.preview;
	const completedAt = navigation.activity.find(item => item.sessionId === sessionId)?.completedAt ?? 0;
	useEffect(() => {
		if (!sessionId || !completedAt || running || preview || obscured) return;
		const check = () => {
			if (document.visibilityState === "visible" && document.hasFocus() && transcript.atLatest()) markRead(sessionId, completedAt);
		};
		const frame = requestAnimationFrame(check);
		const controller = new AbortController();
		const { signal } = controller;
		transcript.scroll.current?.addEventListener("scroll", check, { signal });
		window.addEventListener("focus", check, { signal });
		document.addEventListener("visibilitychange", check, { signal });
		return () => { cancelAnimationFrame(frame); controller.abort(); };
	}, [sessionId, running, preview, obscured, completedAt, markRead, transcript.showLatest]);
	return { content, sessionId, transcript, locate, clearLocation, obscured };
}

export function conversationStatus(gui: Gui, content: ConversationContent, protocol: string | undefined): { label: string; spinning?: boolean; summary?: SessionSnapshot["compacting"] } {
	if (!gui.connection.connected) return { label: connectionLabels[gui.connection.reconnecting ? "connecting" : gui.connection.status] };
	if (content.state === "offline") return { label: `${protocol} 未连接` };
	if (content.state === "ready" && content.snapshot.remoteDisconnected) return { label: `${protocol} 已断开` };
	if (gui.session?.dialogs.length) return { label: "等待操作" };
	if (content.state === "placeholder") return content.error !== null ? { label: "启动失败" } : content;
	if (content.snapshot.running) return { label: "运行中", spinning: true, summary: content.snapshot.compacting };
	return { label: "就绪" };
}
