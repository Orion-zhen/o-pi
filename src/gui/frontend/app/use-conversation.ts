import { useMemo } from "react";
import type { SessionSnapshot } from "../../../harness/runtime/presentation/protocol/state.ts";
import { connectionLabels } from "@/connection/connection.ts";
import { locateTranscript } from "../../../harness/runtime/presentation/transcript/transcript-location.ts";
import type { useGui } from "./use-gui.ts";

type Gui = ReturnType<typeof useGui>;
export function useConversation({ connection, session, startupError, navigation }: Gui, location: { sessionId: string; entryId: string } | undefined) {
	const waiting = connection.navigating || connection.status === "connecting" || connection.status === "disconnected";
	const visible = waiting && session?.state === "ready" ? null : session;
	const history = visible?.snapshot;
	const target = location && location.sessionId === history?.sessionId ? location.entryId : undefined;
	const located = useMemo(() => history && locateTranscript(history, target), [history?.entries, history?.contextEntryIds, history?.leafId, target]);
	if (visible && visible.state !== "loading" && located) return { ...visible, located, entryId: target };
	const empty = !waiting && connection.connected && !session;
	const error = empty ? startupError : null;
	const chooseWorkspace = empty && navigation.workspaceRoot !== "";
	return { state: "placeholder" as const, snapshot: null, view: visible?.view, entryId: target, located: null,
		loading: visible?.state === "loading" ? visible : null, error, label: chooseWorkspace ? "选择工作区" : "正在加载", spinning: !chooseWorkspace };
}

export function conversationStatus(gui: Gui, content: ReturnType<typeof useConversation>, protocol: string | undefined): { label: string; spinning?: boolean; summary?: SessionSnapshot["compacting"] } {
	if (!gui.connection.connected) return { label: connectionLabels[gui.connection.status] };
	if (content.state === "offline") return { label: `${protocol} 未连接` };
	if (content.state === "ready" && content.snapshot.remoteDisconnected) return { label: `${protocol} 已断开` };
	if (gui.session?.dialogs.length) return { label: "等待操作" };
	if (content.state === "placeholder") return content.error !== null ? { label: "启动失败" } : content;
	if (content.snapshot.running) return { label: "运行中", spinning: true, summary: content.snapshot.compacting };
	return { label: "就绪" };
}
