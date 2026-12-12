import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "../../session/history/types.ts";
import type { CacheStats, TurnStats, UsageGroup, UsageSource, UsageStats, UsageTotals } from "./types.ts";

function emptyTotals(): UsageTotals {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 };
}

function hasCost({ cost }: Usage) {
	return cost.total > 0 || cost.totalFromProvider === true;
}

function addCost(totals: Pick<UsageTotals, "costFromProvider" | "costUsd">, usage: Usage) {
	totals.costFromProvider = totals.costFromProvider !== false && usage.cost.totalFromProvider === true;
	if (!hasCost(usage)) return;
	totals.costUsd = (totals.costUsd ?? 0) + usage.cost.total;
	return totals.costUsd;
}

function addUsage(totals: UsageTotals, usage: Usage) {
	totals.inputTokens += usage.input;
	totals.outputTokens += usage.output;
	totals.cacheReadTokens += usage.cacheRead;
	totals.cacheWriteTokens += usage.cacheWrite;
	if (usage.reasoning !== undefined) totals.reasoningTokens = (totals.reasoningTokens ?? 0) + usage.reasoning;
	if (usage.imageOutput !== undefined) totals.imageOutputTokens = (totals.imageOutputTokens ?? 0) + usage.imageOutput;
	if (usage.cacheWrite1h !== undefined) totals.cacheWrite1hTokens = (totals.cacheWrite1hTokens ?? 0) + usage.cacheWrite1h;
	totals.totalObservedTokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	return addCost(totals, usage);
}

/** 对话轮次和命中率只统计 assistant，不包含后台请求。 */
export function summarizeUsage(messages: readonly AssistantMessage[]): { usage: UsageStats; cache: CacheStats; turns: TurnStats | null } {
	const usage = emptyTotals();
	const cache: CacheStats = {};
	const last = messages.at(-1)?.usage;
	if (!last) return { usage, cache, turns: null };

	let completeCost: number | undefined = 0;
	for (const message of messages) {
		const subtotal = addUsage(usage, message.usage);
		if (completeCost !== undefined) completeCost = subtotal;
	}
	const prompt = last.input + last.cacheRead + last.cacheWrite;
	const totalPrompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
	if (prompt > 0) cache.latestHitRate = last.cacheRead / prompt * 100;
	if (totalPrompt > 0) cache.totalHitRate = usage.cacheReadTokens / totalPrompt * 100;
	if (usage.cacheWriteTokens > 0) cache.readWriteRatio = usage.cacheReadTokens / usage.cacheWriteTokens;

	const turns: TurnStats = {
		last: { tokens: prompt + last.output, costFromProvider: last.cost.totalFromProvider === true },
		average: { tokens: usage.totalObservedTokens / messages.length, costFromProvider: usage.costFromProvider === true },
	};
	if (hasCost(last)) turns.last.costUsd = last.cost.total;
	if (completeCost !== undefined) turns.average.costUsd = completeCost / messages.length;
	return { usage, cache, turns };
}

/** 保温是模型费用的子集。工具只计父结果，摘要按条目计一次。 */
export function summarizeSessionUsage(entries: readonly SessionEntry[]) {
	const messages: AssistantMessage[] = [];
	const additional: Usage[] = [];
	const groups = new Map<string, UsageGroup>();
	const cacheWarming: NonNullable<UsageStats["cacheWarming"]> = { requests: 0, tokens: 0 };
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
				addCost(cacheWarming, entry.usage);
			}
		} else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
			additional.push(entry.usage);
			add(entry.usage, { kind: "summary" });
		}
	}
	const { usage, cache, turns } = summarizeUsage(messages);
	for (const extra of additional) addUsage(usage, extra);
	if (cacheWarming.requests > 0) usage.cacheWarming = cacheWarming;
	return { usage, cache, turns, byModel: [...groups.values()] };
}
