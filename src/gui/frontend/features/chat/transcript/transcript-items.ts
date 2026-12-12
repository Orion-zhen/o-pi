import { SKILL_CONTEXT_MESSAGE } from "../../../../../harness/context/skills/types.ts";
import type { GuiMessage, GuiStandaloneMessage } from "../../../../shared/messages/types.ts";
import type { GuiSnapshot } from "../../../../shared/protocol/state.ts";
import type { replyMetrics } from "../messages/metrics.ts";
import type { ToolActivity } from "../tools/activity.ts";

type BoundaryMessage = Exclude<GuiStandaloneMessage, { role: "custom" }>
	| (Extract<GuiStandaloneMessage, { role: "custom" }> & { customType: typeof SKILL_CONTEXT_MESSAGE });

export function isReplyBoundary(message: GuiMessage): message is BoundaryMessage {
	return message.role === "user" || message.role === "bashExecution" || message.role === "compactionSummary" || message.role === "branchSummary"
		|| message.role === "custom" && message.customType === SKILL_CONTEXT_MESSAGE && message.display !== false;
}

export type TranscriptSource = Pick<GuiSnapshot, "models" | "streamingMessage" | "liveTools" | "streaming" | "retrying" | "compacting"> & { messages: GuiMessage[] };

export const idleTranscript = {
	models: [], liveTools: [], streamingMessage: null, streaming: false, retrying: false, compacting: false,
} satisfies Omit<TranscriptSource, "messages">;

export type TranscriptItem = { key: string; messageIndex: number } & (
	| { kind: "message"; message: GuiStandaloneMessage }
	| { kind: "text"; text: string; answer: boolean; blockIndex: number; active: boolean;
		identity: { model: string; timestamp: number }; metrics: ReturnType<typeof replyMetrics>; speed: number | null }
	| { kind: "thinking"; text: string; active: boolean }
	| { kind: "tool"; tool: ToolActivity; pruned: boolean }
	| { kind: "error"; text: string }
);
