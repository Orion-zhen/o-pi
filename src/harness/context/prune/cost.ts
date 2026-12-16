import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getSystemMessageText, normalizeContext, resolveTranscript, type Api, type AssistantMessage, type Message, type Model, type UserMessage } from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { calculateContextTokens } from "../budget.ts";
import { convertToLlm } from "../convert.ts";
import { countTextTokensSync, ESTIMATED_IMAGE_TOKENS, type TokenCounterScope } from "../token-counter.ts";

export interface PruneCostPreview {
	fullTokens: number;
	prunedTokens: number;
	keepCostUsd: number;
	pruneCostUsd: number;
	shouldPrune: boolean;
}

export function previewPruneCost(model: Model<Api>, before: AgentMessage[], after: AgentMessage[]): PruneCostPreview {
	const compat = model.compat;
	const supportsPatches = compat && "supportsMidConvoSystemMessages" in compat && compat.supportsMidConvoSystemMessages;
	const project = (messages: AgentMessage[]) => transformMessages(resolveTranscript(
		normalizeContext({ messages: convertToLlm(messages) }), supportsPatches,
	).messages, model);
	const original = project(before), edited = project(after);
	let shared = 0;
	while (shared < edited.length && isDeepStrictEqual(original[shared], edited[shared])) shared++;
	const scope = { modelId: model.id };
	const prefix = estimate(edited.slice(0, shared), scope);
	const originalTail = estimate(original.slice(shared), scope);
	const editedTail = estimate(edited.slice(shared), scope);
	const fullTokens = prefix.tokens + originalTail.tokens;
	const prunedTokens = prefix.tokens + editedTail.tokens;
	const cached = Math.min(fullTokens, lastCacheableTokens(before));
	const miss = before.some(m => m.role === "assistant" && m.usage.cacheWrite > 0) ? "cacheWrite" : "input";
	const keepCostUsd = promptCost(model.cost, fullTokens, cached, miss);
	const pruneCostUsd = promptCost(model.cost, prunedTokens, Math.min(cached, prefix.tokens), miss);
	const lowConfidence = prefix.lowConfidence || originalTail.lowConfidence || editedTail.lowConfidence;
	const shouldPrune = lowConfidence ? pruneCostUsd < keepCostUsd : pruneCostUsd <= keepCostUsd * 1.1;
	return { fullTokens, prunedTokens, keepCostUsd, pruneCostUsd, shouldPrune };
}

function estimate(messages: readonly Message[], scope: TokenCounterScope) {
	let tokens = 0;
	let lowConfidence = false;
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
	}
	return { tokens, lowConfidence };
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
