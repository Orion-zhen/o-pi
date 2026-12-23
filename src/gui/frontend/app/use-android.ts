import { useEffect, useEffectEvent } from "react";
import { androidRequest, incomingFiles, incomingPath, listenAndroid, type AndroidBridge, type AndroidCommand } from "@/connection/android.ts";
import { appendAttachments, prepareAttachments } from "@/features/chat/composer/attachments.ts";
import type { useGui } from "./use-gui.ts";

export function useAndroid(gui: ReturnType<typeof useGui>, closeSidebar: () => void) {
	const { navigation, panels, session, editor, connection } = gui;
	const ready = connection.connected && !connection.navigating && !!session && session.state !== "loading";
	const run = useEffectEvent(async (bridge: AndroidBridge, command: AndroidCommand, signal: AbortSignal) => {
		const ids = command.kind === "view" ? [command.id] : command.kind === "share" ? command.files : [];
		try {
			if (!session) return;
			const { cwd, globalSend } = navigation;
			closeSidebar();
			panels.closePanel();
			panels.setSessionPanelOpen(false);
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
					appendAttachments(editor.views, session.view, additions, command.text);
					break;
				}
			}
		} catch (error) {
			if (!signal.aborted || ids.length === 0) navigation.setError(error);
		} finally {
			for (const id of ids) androidRequest({ kind: "release", id }, bridge);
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
