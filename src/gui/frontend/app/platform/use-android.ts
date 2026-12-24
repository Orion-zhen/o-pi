import { useEffect, useEffectEvent } from "react";
import { androidRequest, type AndroidBridge, type AndroidCommand } from "../../../shared/protocol/android.ts";
import { incomingFiles, incomingPath, listenAndroid } from "@/connection/android.ts";
import { appendAttachments, prepareAttachments } from "@/features/chat/composer/attachments.ts";
import type { SessionView } from "@/features/sessions/session-state.ts";
import type { SessionViews } from "@/features/sessions/session-views.ts";
import type { Navigation } from "../use-gui.ts";

export function useAndroid({ navigation, session, views, navigating, closeOverlays }: {
	navigation: Pick<Navigation, "connected" | "cwd" | "globalSend" | "openFile" | "setError">;
	session: SessionView | null;
	views: SessionViews;
	navigating: boolean;
	closeOverlays: () => void;
}) {
	const ready = navigation.connected && !navigating && !!session && session.state !== "loading";
	const run = useEffectEvent(async (bridge: AndroidBridge, command: AndroidCommand, signal: AbortSignal) => {
		const ids = command.kind === "view" ? [command.id] : command.kind === "share" ? command.files : [];
		try {
			if (!session) return;
			const { cwd, globalSend } = navigation;
			closeOverlays();
			switch (command.kind) {
				case "new": return await session.send({ action: "new" });
				case "workspace": return await globalSend({ action: "workspace", path: command.path });
				case "session": {
					if (session.target.id === command.id) return;
					return await globalSend({ action: "openSession", path: command.path });
				}
				case "view": {
					const path = await incomingPath(bridge, command.id, cwd, signal);
					signal.throwIfAborted();
					navigation.openFile(path);
					break;
				}
				case "share": {
					const additions = await prepareAttachments(incomingFiles(bridge, ids, cwd, signal), signal);
					signal.throwIfAborted();
					appendAttachments(views, session.view, additions, command.text);
					break;
				}
			}
		} catch (error) {
			if (!signal.aborted || ids.length === 0) navigation.setError(error);
		} finally {
			for (const id of ids) androidRequest(bridge, { kind: "release", id });
		}
	});
	useEffect(() => {
		const bridge = window.opiAndroid;
		if (!ready || !bridge) return;
		const controller = new AbortController();
		const stop = listenAndroid(bridge, command => { void run(bridge, command, controller.signal); });
		return () => { stop(); controller.abort(); };
	}, [ready, session?.target.id]);
}
