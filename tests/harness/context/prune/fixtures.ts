import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import type { PruneState } from "../../../../src/harness/context/prune/state.ts";

export const model = OPENAI_CODEX_MODELS["gpt-5.6-sol"];

export function user(content: UserMessage["content"]): UserMessage {
	return { role: "user", content, timestamp: 1 };
}

export function assistant(content: AssistantMessage["content"], input = 80): AssistantMessage {
	return {
		role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
		usage: { input, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: input + 12,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: content.some(block => block.type === "toolCall") ? "toolUse" : "stop", timestamp: 2,
	};
}

export function toolResult(toolCallId: string, output: string | ToolResultMessage["content"]): ToolResultMessage {
	return { role: "toolResult", toolCallId, toolName: "read", isError: false, timestamp: 3,
		content: typeof output === "string" ? [{ type: "text", text: output }] : output };
}

export function pruneState(toolCallIds: string[], previousToolCallIds: string[] = []): PruneState {
	return { operation: "prune", toolCallIds, previousToolCallIds };
}

export function restoreState(toolCallIds: string[], restoredEntryId: string): PruneState {
	return { operation: "restore", toolCallIds, restoredEntryId };
}
