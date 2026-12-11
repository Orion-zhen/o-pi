import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getSystemMessageText, normalizeContext, resolveTranscript, type Api, type AssistantMessage, type Message, type Model, type UserMessage } from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { calculateContextTokens } from "../runtime/session/context-budget.ts";
import { convertToLlm } from "../session/convert.ts";
import { countTextTokensSync, ESTIMATED_IMAGE_TOKENS, type TokenCounterScope } from "../token-counter/count.ts";

export interface PruneCostPreview {
	fullTokens: number;
	prunedTokens: number;
	keepCostUsd: number;
	pruneCostUsd: number;
	shouldPrune: boolean;
}

interface PruneContext {
	raw: readonly AgentMessage[];
	before: AgentMessage[];
	after: AgentMessage[];
	candidates: ReadonlySet<string>;
}

export function previewPruneCost(model: Model<Api>, { raw, before, after, candidates }: PruneContext): PruneCostPreview {
	const compat = model.compat;
	const supportsPatches = compat && "supportsMidConvoSystemMessages" in compat && compat.supportsMidConvoSystemMessages;
	const project = (messages: AgentMessage[]) => transformMessages(resolveTranscript(
		normalizeContext({ messages: convertToLlm(messages) }), supportsPatches,
	).messages, model);
	const scope = { modelId: model.id, provider: model.provider, baseUrl: model.baseUrl };
	const full = estimate(project(before), scope, candidates);
	const pruned = estimate(project(after), scope);
	const cached = Math.min(full.tokens, lastCacheableTokens(before));
	const prefix = Math.min(pruned.tokens, cached, full.prefixTokens);
	const miss = raw.some(m => m.role === "assistant" && m.usage.cacheWrite > 0) ? "cacheWrite" : "input";
	const keepCostUsd = promptCost(model.cost, full.tokens, cached, miss);
	const pruneCostUsd = promptCost(model.cost, pruned.tokens, prefix, miss);
	const shouldPrune = full.lowConfidence || pruned.lowConfidence ? pruneCostUsd < keepCostUsd : pruneCostUsd <= keepCostUsd * 1.1;
	return { fullTokens: full.tokens, prunedTokens: pruned.tokens, keepCostUsd, pruneCostUsd, shouldPrune };
}

function touchesCandidate(message: Message, ids: ReadonlySet<string>): boolean {
	if (message.role === "toolResult") return ids.has(message.toolCallId);
	return message.role === "assistant" && message.content.some(block => block.type === "toolCall" && ids.has(block.id));
}

function estimate(messages: readonly Message[], scope: TokenCounterScope, candidates?: ReadonlySet<string>) {
	let tokens = 0;
	let lowConfidence = false;
	let prefixTokens = 0;
	function addText(text: string) {
		const count = countTextTokensSync(text, scope);
		tokens += count.tokens;
		lowConfidence ||= count.confidence === "low";
	}
	function addContent(content: UserMessage["content"]) {
		if (typeof content === "string") return addText(content);
		for (const block of content) {
			if (block.type === "text") addText(block.text);
			else {
				tokens += ESTIMATED_IMAGE_TOKENS;
				lowConfidence = true;
			}
		}
	}
	for (const message of messages) {
		switch (message.role) {
			case "system":
				addText(getSystemMessageText(message));
				if (message.toolsAdded?.length) addText(JSON.stringify(message.toolsAdded));
				if (message.toolsRemoved?.length) addText(JSON.stringify(message.toolsRemoved));
				break;
			case "user":
				addContent(message.content);
				break;
			case "assistant":
				for (const block of message.content) {
					if (block.type === "text") addText(block.text);
					else if (block.type === "thinking") addText(block.thinking);
					else addText(`${block.name} ${JSON.stringify(block.arguments)}`);
				}
				break;
			case "toolResult":
				addText(message.toolName);
				addContent(message.content);
				break;
		}
		if (candidates) {
			if (touchesCandidate(message, candidates)) candidates = undefined;
			else prefixTokens = tokens;
		}
	}
	return { tokens, lowConfidence, prefixTokens };
}

function lastCacheableTokens(messages: readonly AgentMessage[]): number {
	const last = messages.findLast((m): m is AssistantMessage => m.role === "assistant" &&
		m.stopReason !== "error" && m.stopReason !== "aborted" && calculateContextTokens(m.usage) > 0);
	return last ? last.usage.input + last.usage.cacheRead + last.usage.cacheWrite : 0;
}

function promptCost(cost: Model<Api>["cost"], tokens: number, cached: number, miss: "input" | "cacheWrite"): number {
	let rates = cost;
	let threshold = -1;
	for (const tier of cost.tiers ?? []) {
		if (tokens > tier.inputTokensAbove && tier.inputTokensAbove > threshold) {
			rates = tier;
			threshold = tier.inputTokensAbove;
		}
	}
	return cached * rates.cacheRead / 1_000_000 + (tokens - cached) * rates[miss] / 1_000_000;
}
