import { useEffect, useRef } from "react";
import type { GlobalQuery, Query } from "../../../shared/protocol/queries.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import type { GuiSnapshot } from "../../../shared/protocol/state.ts";
import { hasContextMessages } from "@/features/chat/transcript/transcript-location.ts";
import type { useNotifications } from "@/ui/notifications.tsx";

export function useStartupChangelog(connected: boolean, snapshot: GuiSnapshot | null, selectedId: string | null,
	query: Query<GlobalQuery>, send: GlobalSend, notify: ReturnType<typeof useNotifications>["notify"], onError: (error: unknown) => void) {
	const started = useRef(false);
	const selected = useRef(selectedId);
	selected.current = selectedId;
	useEffect(() => {
		if (!connected || !snapshot || started.current) return;
		if (hasContextMessages(snapshot)) { started.current = true; return; }
		const read = () => {
			if (document.visibilityState !== "visible" || started.current) return;
			started.current = true;
			void query({ query: "startupChangelog" }).then((value) => {
				if (!value) return;
				if (selected.current !== snapshot.sessionId) return send({ action: "startupChangelog", shown: false });
				let acknowledged = false;
				notify(`opi 已更新至 v${value.version}`, "success", {
					detailsMarkdown: value.markdown,
					onShown() {
						if (acknowledged) return;
						acknowledged = true;
						void send({ action: "startupChangelog", shown: true }).catch(onError);
					},
				});
			}).catch(onError);
		};
		read();
		document.addEventListener("visibilitychange", read);
		return () => document.removeEventListener("visibilitychange", read);
	}, [connected, snapshot, query, send, notify, onError]);
}
