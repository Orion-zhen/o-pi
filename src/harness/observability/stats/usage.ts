import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { WorkspaceModels } from "../../models/workspace-models.ts";
import type { SessionEntry } from "../../session/history/types.ts";
import type { CacheStats, TurnStats, UsageGroup, UsageSource, UsageStats, UsageTotals } from "./types.ts";

export function emptyTotals(): UsageTotals {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 };
}

export type Pricing = Pick<WorkspaceModels, "isConfiguredFree">;

function resolveCost({ cost, totalTokens }: Usage, source?: UsageSource, models?: Pricing) {
	if (cost.total > 0 || cost.totalFromProvider) return cost.total;
	if (cost.total === 0 && totalTokens > 0 && source?.kind === "model" && models?.isConfiguredFree(source.provider, source.model)) return 0;
}

function addCost(totals: Pick<UsageTotals, "costFromProvider" | "costUsd">, usage: Usage, amount: number | undefined) {
	totals.costFromProvider = totals.costFromProvider !== false && usage.cost.totalFromProvider === true;
	if (amount === undefined) return;
	totals.costUsd = (totals.costUsd ?? 0) + amount;
	return totals.costUsd;
}

function addUsage(totals: UsageTotals, usage: Usage, amount: number | undefined) {
	totals.inputTokens += usage.input;
	totals.outputTokens += usage.output;
	totals.cacheReadTokens += usage.cacheRead;
	totals.cacheWriteTokens += usage.cacheWrite;
	if (usage.reasoning !== undefined) totals.reasoningTokens = (totals.reasoningTokens ?? 0) + usage.reasoning;
	if (usage.imageOutput !== undefined) totals.imageOutputTokens = (totals.imageOutputTokens ?? 0) + usage.imageOutput;
	if (usage.cacheWrite1h !== undefined) totals.cacheWrite1hTokens = (totals.cacheWrite1hTokens ?? 0) + usage.cacheWrite1h;
	totals.totalObservedTokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	return addCost(totals, usage, amount);
}

/** 对话轮次和命中率只统计 assistant，不包含后台请求。 */
class ConversationUsage {
	private usage = emptyTotals();
	private count = 0;
	private completeCost: number | undefined = 0;
	private latest?: Usage;
	private lastCost: number | undefined;

	add(usage: Usage, amount: number | undefined) {
		const subtotal = addUsage(this.usage, usage, amount);
		this.count++;
		if (this.completeCost !== undefined) this.completeCost = subtotal;
		this.latest = usage;
		this.lastCost = amount;
	}

	result() {
		const { usage, latest: last, count, lastCost } = this;
		const cache: CacheStats = {};
		if (!last) return { usage, cache, turns: null };
		const prompt = last.input + last.cacheRead + last.cacheWrite;
		const totalPrompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
		if (prompt > 0) cache.latestHitRate = last.cacheRead / prompt * 100;
		if (totalPrompt > 0) cache.totalHitRate = usage.cacheReadTokens / totalPrompt * 100;
		if (usage.cacheWriteTokens > 0) cache.readWriteRatio = usage.cacheReadTokens / usage.cacheWriteTokens;
		const turns: TurnStats = {
			last: { tokens: prompt + last.output, costFromProvider: last.cost.totalFromProvider === true },
			average: { tokens: usage.totalObservedTokens / count, costFromProvider: usage.costFromProvider === true },
		};
		if (lastCost !== undefined) turns.last.costUsd = lastCost;
		if (this.completeCost !== undefined) turns.average.costUsd = this.completeCost / count;
		return { usage, cache, turns };
	}
}

export function summarizeUsage(messages: readonly AssistantMessage[]) {
	const conversation = new ConversationUsage();
	for (const { usage } of messages) conversation.add(usage, resolveCost(usage));
	return conversation.result();
}

/** 保温是模型费用的子集。工具只计父结果，摘要按条目计一次。 */
export function summarizeSessionUsage(entries: readonly SessionEntry[], models?: Pricing) {
	const usage: UsageStats = emptyTotals();
	const conversation = new ConversationUsage();
	const groups = new Map<string, UsageGroup>();
	function add(item: Usage, source: UsageSource) {
		const key = source.kind === "model" ? JSON.stringify([source.provider, source.model]) : source.kind;
		const row = groups.get(key) ?? { ...source, ...emptyTotals() };
		const amount = resolveCost(item, source, models);
		addUsage(row, item, amount);
		addUsage(usage, item, amount);
		groups.set(key, row);
		return amount;
	}
	for (const entry of entries) {
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "assistant") {
				const amount = add(message.usage, { kind: "model", provider: message.provider, model: message.responseModel ?? message.model });
				conversation.add(message.usage, amount);
			} else if (message.role === "toolResult" && message.usage) add(message.usage, { kind: "tool" });
		} else if (entry.type === "usage") {
			const amount = add(entry.usage, { kind: "model", provider: entry.provider, model: entry.model });
			if (entry.kind !== "cache_warm") continue;
			const warming = usage.cacheWarming ??= { requests: 0, tokens: 0 };
			warming.requests++;
			warming.tokens += entry.usage.input + entry.usage.output + entry.usage.cacheRead + entry.usage.cacheWrite;
			addCost(warming, entry.usage, amount);
		} else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
			add(entry.usage, { kind: "summary" });
		}
	}
	const { cache, turns } = conversation.result();
	return { usage, cache, turns, byModel: [...groups.values()] };
}
