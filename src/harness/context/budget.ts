import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type AssistantMessage } from "@earendil-works/pi-ai";
import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { SessionProjection } from "../session/history/types.ts";

export function contextUsageTokens(message: AssistantMessage): number {
	if (message.stopReason === "aborted" || message.stopReason === "error" || !message.usage) return 0;
	return calculateContextTokens(message.usage);
}

function lastUsage({ entries, messages, branch }: SessionProjection) {
	let next = messages.length;
	let tokens = 0;
	const entry = entries.findLast(({ messages }) => {
		const [message] = messages;
		if (message?.role === "assistant") {
			tokens = contextUsageTokens(message);
			if (tokens > 0) return true;
		}
		next -= messages.length;
		return false;
	});
	return entry ? { tokens, next, later: branch.slice(branch.lastIndexOf(entry.sourceEntry) + 1) } : null;
}

export function estimateProjectedContextTokens(projection: SessionProjection, usage = lastUsage(projection)) {
	const { messages } = projection;
	if (usage && !usage.later.some(entry => entry.type === "context_edit" || entry.type === "compaction")) {
		return messages.slice(usage.next).reduce((sum, message) => sum + estimateTokens(message), usage.tokens);
	}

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
	const usage = lastUsage(projection);
	// 压缩前的模型用量已经失效，等待当前投影中首条有效的压缩后用量。
	if ((usage?.later ?? projection.branch).some(entry => entry.type === "compaction")) {
		return { tokens: null, contextWindow, percent: null };
	}
	const tokens = estimateProjectedContextTokens(projection, usage);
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
