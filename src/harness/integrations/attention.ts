import type { Notices } from "../session/settings/types.ts";
import { contentText } from "@earendil-works/pi-ai";

export type Attention = {
	sessionId: string;
	silent: boolean;
	name: string | undefined;
	firstMessage: string;
} & ({ kind: "approval"; toolName: string } | { kind: "completed" });

/** 只投递业务事实，不依赖窗口、终端或系统通知。 */
export function observeAttention(manager: Pick<import("../session/history/manager.ts").SessionManager, "getBranch" | "getEntries" | "getSessionId" | "getSessionName">, receive: (event: Attention) => void, notices: () => Notices) {
	const emit = (event: { kind: "completed" } | { kind: "approval"; toolName: string }) => {
		const { enabled, silent } = notices()[event.kind];
		if (!enabled) return;
		const first = manager.getEntries().find((entry) => entry.type === "message" && entry.message.role === "user");
		const content = first?.type === "message" && first.message.role === "user" ? first.message.content : "";
		receive({ ...event, silent, sessionId: manager.getSessionId(), name: manager.getSessionName(),
			firstMessage: contentText(content, " ") });
	};
	return {
		approval(toolName: string) { emit({ kind: "approval", toolName }); },
		settled(aborted: boolean) {
			if (aborted) return;
			const last = manager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "assistant");
			if (last?.type === "message" && last.message.role === "assistant" && ["error", "aborted"].includes(last.message.stopReason)) return;
			emit({ kind: "completed" });
		},
	};
}
