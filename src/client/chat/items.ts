import { SKILL_CONTEXT_MESSAGE } from "../../harness/context/skills/types.ts";
import type { ChatMessage, StandaloneMessage } from "../../protocol/messages.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { replyMetrics } from "./reply-metrics.ts";
import type { ToolActivity } from "./tool-activity.ts";

type BoundaryMessage = Exclude<StandaloneMessage, { role: "custom" }>
	| (Extract<StandaloneMessage, { role: "custom" }> & { customType: typeof SKILL_CONTEXT_MESSAGE });

export function isReplyBoundary(message: ChatMessage): message is BoundaryMessage {
	return message.role === "user" || message.role === "bashExecution" || message.role === "compactionSummary" || message.role === "branchSummary"
		|| message.role === "custom" && message.customType === SKILL_CONTEXT_MESSAGE && message.display !== false;
}

export type TranscriptSource = Pick<SessionSnapshot, "models" | "streamingMessage" | "liveTools" | "streaming" | "pausing" | "retrying" | "compacting" | "canResume"> & { messages: ChatMessage[] };

export const idleTranscript = {
	models: [], liveTools: [], streamingMessage: null, streaming: false, pausing: false, canResume: false, retrying: false, compacting: false,
} satisfies Omit<TranscriptSource, "messages">;

export type TranscriptItem = { key: string; messageIndex: number } & (
	| { kind: "message"; message: StandaloneMessage }
	| { kind: "text"; text: string; answer: boolean; blockIndex: number; active: boolean;
		identity: { model: string; timestamp: number }; metrics: ReturnType<typeof replyMetrics>; speed: number | null }
	| { kind: "thinking"; text: string; active: boolean }
	| { kind: "tool"; tool: ToolActivity; pruned: boolean }
	| { kind: "error"; text: string }
);
