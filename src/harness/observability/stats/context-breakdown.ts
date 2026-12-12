import { convertToLlm } from "../../context/convert.ts";
import type { ContextUsage } from "../../context/budget.ts";
import type { ToolInfo } from "../../tools/discovery/directory.ts";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model } from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { countContentTokens, type TokenCounterScope } from "../../context/token-counter.ts";
import type { ContextBreakdownItem, ContextStats } from "./types.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../context/skills/types.ts";

interface ContextBreakdownInput {
	usage: ContextUsage | undefined;
	systemPrompt: string;
	activeTools: string[];
	allTools: ToolInfo[];
	messages: AgentMessage[];
	model: Model<Api> | undefined;
}

/** 基于 Pi 公开 session/context 数据生成当前请求窗口的估算拆分。 */
export async function buildContextBreakdown(input: ContextBreakdownInput): Promise<ContextStats> {
	const totalTokens = input.usage?.tokens ?? undefined;
	const contextWindow = input.usage?.contextWindow;
	const activeToolInfos = selectActiveToolInfos(input.allTools, input.activeTools);
	const model = input.model;
	const counter: TokenCounterScope = model ? { modelId: model.id, baseUrl: model.baseUrl } : {};
	const systemPromptTokens = await countContentTokens(input.systemPrompt, counter);
	const toolDefinitionTokens = await estimateToolDefinitions(activeToolInfos, counter);
	const projectContextTokens = await countContentTokens(extractTaggedSection(input.systemPrompt, "project_context"), counter);
	const subagentTokens = await countContentTokens(extractTaggedSection(input.systemPrompt, "subagents"), counter);
	const systemTokens = systemPromptTokens - projectContextTokens - subagentTokens;
	let skillTokens = 0;
	const conversation: AgentMessage[] = [];
	for (const message of input.messages) {
		if (message.role === "custom" && message.customType === SKILL_CONTEXT_MESSAGE) {
			skillTokens += await countContentTokens(message.content, counter);
		} else conversation.push(message);
	}
	const messages = convertToLlm(conversation);
	const stats = await estimateMessages(model ? transformMessages(messages, model) : messages, counter);
	const items = [
		item("system", systemTokens),
		item("tool_definitions", toolDefinitionTokens),
		item("project_context", projectContextTokens),
		item("subagents", subagentTokens),
		item("skills", skillTokens),
		item("conversation_history", stats.historyTokens),
		item("tool_calls", stats.toolCallTokens),
		item("tool_outputs", stats.toolOutputTokens),
		item("current_user", stats.currentUserTokens),
	].filter(entry => entry.tokens > 0);

	const knownTokens = items.reduce((total, entry) => total + entry.tokens, 0);
	const displayTotal = totalTokens ?? knownTokens;
	const unknownDelta = totalTokens !== undefined ? Math.max(0, totalTokens - knownTokens) : 0;
	if (unknownDelta > 0) items.push(item("unknown_delta", unknownDelta));

	return {
		...(displayTotal > 0 ? { totalTokens: displayTotal } : {}),
		...(contextWindow !== undefined ? { contextWindow } : {}),
		...(input.usage?.percent != null ? { percent: input.usage.percent } : {}),
		...(contextWindow !== undefined && totalTokens !== undefined ? { remainingTokens: Math.max(0, contextWindow - totalTokens) } : {}),
		confidence: totalTokens === undefined ? "estimated" : "mixed",
		items: displayTotal > 0 ? items.map(entry => ({ ...entry, share: entry.tokens / displayTotal * 100 })) : items,
	};
}

function item(id: ContextBreakdownItem["id"], tokens: number): ContextBreakdownItem {
	return { id, tokens: Math.round(tokens) };
}

async function estimateToolDefinitions(activeTools: ToolInfo[], counter: TokenCounterScope): Promise<number> {
	if (activeTools.length === 0) return 0;
	const definitions = activeTools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters,
	}));
	return countContentTokens(JSON.stringify(definitions), counter);
}

function extractTaggedSection(text: string, tag: string): string {
	const pattern = new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "i");
	return text.match(pattern)?.[0] ?? "";
}

function selectActiveToolInfos(allTools: ToolInfo[], activeToolNames: string[]): ToolInfo[] {
	const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]));
	return activeToolNames.map((name) => toolsByName.get(name)).filter((tool): tool is ToolInfo => tool !== undefined);
}

async function estimateMessages(messages: Message[], counter: TokenCounterScope) {
	let historyTokens = 0;
	let toolCallTokens = 0;
	let toolOutputTokens = 0;
	let currentUserTokens = 0;
	const latestUser = messages.findLast(message => message.role === "user");
	for (const message of messages) {
		if (message.role === "user") {
			const tokens = await countContentTokens(message.content, counter);
			if (message === latestUser) currentUserTokens += tokens;
			else historyTokens += tokens;
		} else if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "text") historyTokens += await countContentTokens(part.text, counter);
				else if (part.type === "thinking") historyTokens += await countContentTokens(part.thinking, counter);
				else if (part.type === "toolCall") toolCallTokens += await countContentTokens(`${part.name} ${JSON.stringify(part.arguments)}`, counter);
			}
		} else if (message.role === "toolResult") {
			toolOutputTokens += await countContentTokens(message.toolName, counter) + await countContentTokens(message.content, counter);
		}
	}
	return { historyTokens, toolCallTokens, toolOutputTokens, currentUserTokens };
}
