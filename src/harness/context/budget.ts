import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type AssistantMessage, type Usage } from "@earendil-works/pi-ai";
import type { SessionProjection } from "../session/history/types.ts";

export function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function hasUsage(message: AgentMessage): message is AssistantMessage {
	return message.role === "assistant" && message.stopReason !== "aborted" && message.stopReason !== "error"
		&& !!message.usage && calculateContextTokens(message.usage) > 0;
}

export function estimateContextTokens(messages: AgentMessage[]) {
	let tokens = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (!message) continue;
		if (hasUsage(message)) return { tokens: tokens + calculateContextTokens(message.usage), lastUsage: message };
		tokens += estimateTokens(message);
	}
	return { tokens, lastUsage: undefined };
}

function lastUsageIndex({ entries, branch }: SessionProjection) {
	const entry = entries.findLast(entry => entry.messages.some(hasUsage));
	return entry ? branch.lastIndexOf(entry.sourceEntry) : -1;
}

export function estimateProjectedContextTokens(projection: SessionProjection, usageIndex = lastUsageIndex(projection)) {
	const { branch, messages } = projection;
	const invalidated = branch.findLastIndex(entry => entry.type === "context_edit" || entry.type === "compaction");
	if (usageIndex > invalidated) return estimateContextTokens(messages).tokens;

	// 旧用量不包含后续编辑或压缩。根据当前消息重估，系统指令只计最终生效的版本。
	const currentSystem = getCurrentSystemMessage(messages);
	let tokens = currentSystem ? estimateTokens(currentSystem) : 0;
	for (const message of messages) {
		if (message.role !== "system") tokens += estimateTokens(message);
	}
	return tokens;
}

export type ContextUsage = ReturnType<typeof contextUsage>;

export function contextUsage(projection: SessionProjection, contextWindow: number) {
	const usageIndex = lastUsageIndex(projection);
	const compactionIndex = projection.branch.findLastIndex(entry => entry.type === "compaction");
	// 压缩前的模型用量已经失效，等待当前投影中首条有效的压缩后用量。
	if (compactionIndex >= 0 && usageIndex <= compactionIndex) return { tokens: null, contextWindow, percent: null };
	const tokens = estimateProjectedContextTokens(projection, usageIndex);
	return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
}

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateTextAndImageContentChars(content: string | Array<{ type: string; text?: string }>): number {
	if (typeof content === "string") {
		return content.length;
	}

	let chars = 0;
	for (const block of content) {
		if (block.type === "text" && block.text) {
			chars += block.text.length;
		} else if (block.type === "image") {
			chars += ESTIMATED_IMAGE_CHARS;
		}
	}
	return chars;
}

export function estimateTokens(message: AgentMessage): number {
	let chars = 0;
	switch (message.role) {
		case "system":
			chars = estimateTextAndImageContentChars(message.content);
			for (const section of Object.values(message.sections ?? {})) {
				if (section) chars += section.length;
			}
			if (message.toolsAdded) chars += JSON.stringify(message.toolsAdded).length;
			break;
		case "assistant":
			for (const block of message.content) {
				if (block.type === "text") chars += block.text.length;
				else if (block.type === "thinking") chars += block.thinking.length;
				else if (block.type === "toolCall") chars += block.name.length + JSON.stringify(block.arguments).length;
			}
			break;
		case "user":
		case "custom":
		case "toolResult":
			chars = estimateTextAndImageContentChars(message.content);
			break;
		case "bashExecution":
			if (message.excludeFromContext) return 0;
			chars = message.command.length + message.output.length;
			break;
		case "branchSummary":
		case "compactionSummary":
			chars = message.summary.length;
			break;
	}
	return Math.ceil(chars / 4);
}
