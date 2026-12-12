import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "../../session/history/types.ts";
import type { CacheStats, UsageGroup, UsageSource, UsageStats, UsageTotals } from "./types.ts";

function emptyTotals(): UsageTotals {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 };
}

function addUsage(totals: UsageTotals, usage: Usage): void {
	totals.inputTokens += usage.input;
	totals.outputTokens += usage.output;
	totals.cacheReadTokens += usage.cacheRead;
	totals.cacheWriteTokens += usage.cacheWrite;
	if (usage.reasoning !== undefined) totals.reasoningTokens = (totals.reasoningTokens ?? 0) + usage.reasoning;
	if (usage.imageOutput !== undefined) totals.imageOutputTokens = (totals.imageOutputTokens ?? 0) + usage.imageOutput;
	if (usage.cacheWrite1h !== undefined) totals.cacheWrite1hTokens = (totals.cacheWrite1hTokens ?? 0) + usage.cacheWrite1h;
	totals.totalObservedTokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	totals.costFromProvider = (totals.costFromProvider ?? true) && usage.cost.totalFromProvider === true;
	if (usage.cost.total > 0 || usage.cost.totalFromProvider === true)
		totals.costUsd = (totals.costUsd ?? 0) + usage.cost.total;
}

/** 对话轮次和命中率只统计 assistant，不包含后台请求。 */
export function summarizeUsage(messages: readonly AgentMessage[]): { usage: UsageStats; cache: CacheStats } {
	const totals: UsageStats = emptyTotals();
	const cache: CacheStats = {};
	let last: Usage | undefined;
	let turns = 0;
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		turns++;
		last = message.usage;
		addUsage(totals, last);
	}
	if (last) {
		const prompt = last.input + last.cacheRead + last.cacheWrite;
		totals.lastTurnTokens = prompt + last.output;
		totals.averageTokensPerAssistantTurn = totals.totalObservedTokens / turns;
		totals.lastCostFromProvider = last.cost.totalFromProvider === true;
		if (last.cost.total > 0 || totals.lastCostFromProvider) totals.lastCostUsd = last.cost.total;
		if (prompt > 0) cache.latestHitRate = last.cacheRead / prompt * 100;
	}
	const totalPrompt = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
	if (totalPrompt > 0) cache.totalHitRate = totals.cacheReadTokens / totalPrompt * 100;
	if (totals.cacheWriteTokens > 0) cache.readWriteRatio = totals.cacheReadTokens / totals.cacheWriteTokens;
	return { usage: totals, cache };
}

/** 保温是模型费用的子集。工具只计父结果，摘要按条目计一次。 */
export function summarizeSessionUsage(entries: readonly SessionEntry[]) {
	const messages: AgentMessage[] = [];
	const additional: Usage[] = [];
	const groups = new Map<string, UsageGroup>();
	const cacheWarming = { requests: 0, tokens: 0, costUsd: 0, costFromProvider: true };
	function add(usage: Usage, source: UsageSource) {
		const key = source.kind === "model" ? JSON.stringify([source.provider, source.model]) : source.kind;
		const row = groups.get(key) ?? { ...source, ...emptyTotals() };
		addUsage(row, usage);
		groups.set(key, row);
	}
	for (const entry of entries) {
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "assistant") {
				messages.push(message);
				add(message.usage, { kind: "model", provider: message.provider, model: message.responseModel ?? message.model });
			} else if (message.role === "toolResult" && message.usage) {
				additional.push(message.usage);
				add(message.usage, { kind: "tool" });
			}
		} else if (entry.type === "usage") {
			additional.push(entry.usage);
			add(entry.usage, { kind: "model", provider: entry.provider, model: entry.model });
			if (entry.kind === "cache_warm") {
				cacheWarming.requests++;
				cacheWarming.tokens += entry.usage.input + entry.usage.output + entry.usage.cacheRead + entry.usage.cacheWrite;
				cacheWarming.costUsd += entry.usage.cost.total;
				cacheWarming.costFromProvider &&= entry.usage.cost.totalFromProvider === true;
			}
		} else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
			additional.push(entry.usage);
			add(entry.usage, { kind: "summary" });
		}
	}
	const { usage, cache } = summarizeUsage(messages);
	for (const extra of additional) addUsage(usage, extra);
	if (cacheWarming.requests > 0) usage.cacheWarming = cacheWarming;
	const byModel = [...groups.values()].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.totalObservedTokens - a.totalObservedTokens);
	return { usage, cache, byModel };
}
