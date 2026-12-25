import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import { connections } from "../../../../harness/workspace/remote/connections/registry.ts";
import { locationProtocol } from "../../../../harness/workspace/remote/connections/target.ts";
import { locateTranscript } from "../../../../client/chat/locate.ts";
import type { Gui, Navigation } from "../use-gui.ts";
import { useStartupMotion } from "../welcome/use-startup-motion.ts";

type ConversationState = Pick<Gui, "session" | "startupError" | "markRead"> & {
	connection: Pick<Gui["connection"], "connected" | "reconnecting" | "navigating">;
	navigation: Pick<Navigation, "cwd" | "workspaceRoot" | "activity" | "canSubmit">;
	inspector: Pick<Gui["inspector"], "dismissOverlay">;
};
type Location = { sessionId: string; entryId: string };
export type ConversationContent = ReturnType<typeof useConversationContent>;
export type ConversationView = ReturnType<typeof useConversation>;

function useConversationContent({ connection, session, startupError, navigation }: ConversationState, location: Location | undefined) {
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

export function useConversation(gui: ConversationState, obscured: boolean) {
	const { session, navigation, inspector, markRead } = gui;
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

	const showWelcome = content.state === "ready" && !preview && content.located.contextCount === 0;
	const startup = useStartupMotion(showWelcome, !!content.snapshot);
	const remote = locationProtocol(navigation.cwd);
	const protocol = remote && connections[remote].label;
	const canInspect = navigation.canSubmit || content.state === "offline";
	return { content, sessionId, transcript, locate, clearLocation, showWelcome, startup, protocol, canInspect };
}
