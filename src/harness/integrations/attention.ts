import type { EventBus } from "../session/events.ts";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../tools/approval/events.ts";

export type Attention = {
	sessionId: string;
	name: string | undefined;
	firstMessage: string;
} & ({ kind: "approval"; toolName: string } | { kind: "completed" });

/** 只投递业务事实，不依赖窗口、终端或系统通知。 */
export function observeAttention(manager: Pick<import("../session/history/manager.ts").SessionManager, "getBranch" | "getEntries" | "getSessionId" | "getSessionName">, events: EventBus, receive: (event: Attention) => void) {
	const emit = (event: { kind: "completed" } | { kind: "approval"; toolName: string }) => {
		const first = manager.getEntries().find((entry) => entry.type === "message" && entry.message.role === "user");
		const content = first?.type === "message" && first.message.role === "user" ? first.message.content : "";
		receive({ ...event, sessionId: manager.getSessionId(), name: manager.getSessionName(),
			firstMessage: typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join(" ") });
	};
	const close = events.on(APPROVAL_STATUS_CHANNEL, data => {
		const event = data as ApprovalStatusEvent;
		if (event.type === "requested") emit({ kind: "approval", toolName: event.toolName });
	});
	return { close, settled(aborted: boolean) {
		if (aborted) return;
		const last = manager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "assistant");
		if (last?.type === "message" && last.message.role === "assistant" && ["error", "aborted"].includes(last.message.stopReason)) return;
		emit({ kind: "completed" });
	} };
}
