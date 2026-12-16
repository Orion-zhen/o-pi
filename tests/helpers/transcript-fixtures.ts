import type { AssistantMessage, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { SKILL_CONTEXT_MESSAGE } from "../../src/harness/context/skills/types.ts";
import { AttachmentStore } from "../../src/host/history/attachment-store.ts";
import { idleTranscript, type TranscriptSource } from "../../src/client/chat/items.ts";
import { prepareTranscript } from "../../src/client/chat/replies.ts";

export function assistant(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "toolUse"): AssistantMessage {
	return {
		role: "assistant", content, api: "openai-completions", provider: "test", model: "test", timestamp: 100,
		stopReason, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}
export const call = { type: "toolCall", id: "read-1", name: "read", arguments: { path: "app.ts", lines: "1-3" } } as const;
export const shell = { type: "toolCall", id: "bash-1", name: "bash", arguments: { command: "bun test" } } as const;
export const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: "read", isError: false, timestamp: 101, content: [{ type: "text", text: "file content" }] };
export function source(value: Partial<Omit<TranscriptSource, "messages" | "streamingMessage">> & {
	messages?: AgentMessage[]; streamingMessage?: AgentMessage | null;
}): TranscriptSource {
	const payloads = new AttachmentStore();
	return { ...idleTranscript, ...value,
		messages: (value.messages ?? []).map((message) => payloads.message(message)),
		streamingMessage: value.streamingMessage ? payloads.message(structuredClone(value.streamingMessage)) : null,
	};
}

export function transcriptRows(snapshot: TranscriptSource) {
	return prepareTranscript(snapshot.messages, snapshot.models)(snapshot);
}

export function replies(snapshot: TranscriptSource) {
	return transcriptRows(snapshot).filter(row => row.kind === "reply");
}

export const user: UserMessage = { role: "user", content: "检查项目", timestamp: 1 };
export const text = (value: string): TextContent => ({ type: "text", text: value });
export const thinking = { type: "thinking", thinking: "检查文件边界" } as const;
export const manualSkill = {
	role: "custom", customType: SKILL_CONTEXT_MESSAGE, content: '<invoked_skill root="skill://development"/>\n\n先检查任务范围。', display: true, timestamp: 200,
	details: { name: "development", root: "skill://development", contentHash: "hash", scope: "user", loadedBy: "manual", deduplicated: false, chars: 8 },
} as const;
export const billedReply = { ...assistant([{ type: "text", text: "完成" }], "stop"), timestamp: 200,
	usage: { input: 120, output: 40, cacheRead: 80, cacheWrite: 10, totalTokens: 250,
		cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.002, total: 0.033, totalFromProvider: true } } };
