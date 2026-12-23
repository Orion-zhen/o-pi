import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { backgroundRequestOptions } from "../../models/requests/stream.ts";
import type { GateContext } from "../tools/context.ts";
import type { ModelUsage } from "../../observability/stats/background-usage.ts";
import type { AutoTitleConfig } from "./config.ts";

export async function generateTitle(
	config: AutoTitleConfig,
	messages: readonly AgentMessage[],
	ctx: Pick<GateContext, "model" | "modelRegistry" | "sessionManager">,
	signal: AbortSignal,
	recordUsage: (message: ModelUsage) => void,
): Promise<string> {
	const transcript: string[] = [];
	for (const message of messages.toReversed()) {
		if (transcript.length === config.max_messages) break;
		if (message.role !== "user" && message.role !== "assistant") continue;
		const text = contentText(message.content).trim();
		if (text) transcript.push(`${message.role === "user" ? "User" : "Assistant"}:\n${truncate(text, 2000)}`);
	}
	if (!transcript.length) throw new Error("Auto-title requires user or assistant text.");
	const model = ctx.modelRegistry.resolveModel(config.model, ctx.model);
	signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
	signal.throwIfAborted();
	const response = await ctx.modelRegistry.stream(
		model,
		{
			systemPrompt: config.system_prompt,
			messages: [{ role: "user", content: `<transcript>\n${transcript.reverse().join("\n\n")}\n</transcript>`, timestamp: Date.now() }],
		},
		{ ...backgroundRequestOptions(model, ctx.sessionManager.getSessionId(), config.thinking_level, signal), maxTokens: 1024 },
	).result();
	signal.throwIfAborted();
	recordUsage(response);
	if (response.stopReason === "error" || response.stopReason === "aborted") {
		throw new Error(response.errorMessage || `Auto-title request ${response.stopReason}.`);
	}
	const title = contentText(response.content, "")
		.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().replace(/^["'`“”‘’]+|["'`“”‘’]+$/gu, "")
		.replace(/\s+/gu, " ").trim();
	if (!title) throw new Error("Auto-title returned an empty title.");
	return truncate(title, 50);
}

function truncate(text: string, limit: number): string {
	let result = "";
	let count = 0;
	for (const character of text) {
		if (count++ === limit) break;
		result += character;
	}
	return result;
}
