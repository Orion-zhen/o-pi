import type { StreamFn, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { contentText, normalizeContext, retryAssistantCall, uuidv7, type Api, type Model, type RetryCallbacks, type RetryPolicy } from "@earendil-works/pi-ai";
import { SUMMARIZATION_SYSTEM_PROMPT } from "./conversation.ts";

export interface SummaryRequest {
	model: Model<Api>;
	signal: AbortSignal;
	thinkingLevel: ThinkingLevel;
	customInstructions?: string;
	streamFn: StreamFn;
	retry: RetryPolicy;
	callbacks: RetryCallbacks;
}

export async function summarize(prompt: string, label: string, request: SummaryRequest) {
	const { model, signal, thinkingLevel, streamFn, retry, callbacks } = request;
	const context = normalizeContext({
		systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
		messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
	});
	const sessionId = uuidv7();
	const response = await retryAssistantCall(async () => (await streamFn(model, context, {
		signal, sessionId, cacheRetention: "none",
		...(model.reasoning && thinkingLevel !== "off" && { reasoning: thinkingLevel }),
	})).result(), retry, signal, callbacks);
	signal.throwIfAborted();
	if (response.stopReason === "aborted") throw new Error(label + " cancelled");
	if (response.stopReason === "error") throw new Error(label + " failed: " + (response.errorMessage || "Unknown error"));
	if (response.stopReason === "length") throw new Error(label + " failed: generation hit the token cap and the summary is incomplete");
	if (response.content.some(block => block.type === "toolCall")) throw new Error(label + " attempted to call a tool");
	return { text: contentText(response.content), usage: response.usage };
}
