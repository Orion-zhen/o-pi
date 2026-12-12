import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { describe, expect, it } from "vitest";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { summarizeSessionUsage, summarizeUsage } from "../../../../src/harness/observability/stats/usage.ts";

describe("stats collector", () => {
	it("空会话不产生费用或命中率，最后一轮零用量清除当前命中率", () => {
		expect(summarizeSessionUsage([])).toEqual({
			usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 },
			cache: {}, byModel: [],
		});
		const { usage, cache } = summarizeUsage([
			assistant("cached", { input: 100, output: 10, cacheRead: 100, cacheWrite: 0, total: 210, cost: 1 }),
			assistant("empty", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }),
		]);
		expect(usage.costUsd).toBe(1);
		expect(usage).not.toHaveProperty("lastCostUsd");
		expect(summarizeUsage([assistant("free", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
			total: 2, cost: 0, fromProvider: true })]).usage).toMatchObject({ costUsd: 0, lastCostUsd: 0, costFromProvider: true, lastCostFromProvider: true });
		expect(cache).toEqual({ totalHitRate: 50 });
	});

	it("从 assistant usage 汇总 token、成本和 cache", () => {
		const messages: AssistantMessage[] = [
			assistant("a1", { input: 1000, output: 200, cacheRead: 3000, cacheWrite: 500, total: 4700, cost: 0.01, fromProvider: true }),
			assistant("a2", { input: 2000, output: 300, cacheRead: 6000, cacheWrite: 1000, total: 9300, cost: 0.02, fromProvider: true }),
		];

		const { usage, cache } = summarizeUsage(messages);

		expect(usage).toMatchObject({
			inputTokens: 3000,
			outputTokens: 500,
			cacheReadTokens: 9000,
			cacheWriteTokens: 1500,
			totalObservedTokens: 14000,
			lastTurnTokens: 9300,
			averageTokensPerAssistantTurn: 7000,
			costUsd: 0.03, costFromProvider: true,
			lastCostUsd: 0.02, lastCostFromProvider: true,
		});
		expect(cache.latestHitRate).toBeCloseTo(66.666, 2);
		expect(cache.totalHitRate).toBeCloseTo(66.666, 2);
		expect(cache.readWriteRatio).toBe(6);
	});

	it("实际响应按提供方和响应模型归组，与后台费用和会话总量对账", () => {
		const manager = createTestSession();
		const reply = assistant("answer", { input: 10, output: 3, cacheRead: 2, cacheWrite: 1, total: 16, cost: 1, fromProvider: true });
		reply.usage = { ...reply.usage, reasoning: 1, cacheWrite1h: 1 };
		manager.appendMessage({ role: "user", content: "分析问题", timestamp: 1 });
		manager.appendMessage({ ...reply, responseModel: "actual" });
		manager.appendUsage("auto_title", "openai", "actual", reply.usage);
		manager.appendMessage({ role: "user", content: "比较方案", timestamp: 3 });
		manager.appendMessage({ ...reply, provider: "other", model: "actual", timestamp: 4 });
		const { usage, byModel } = summarizeSessionUsage(manager.getEntries());
		expect(byModel).toMatchObject([
			{ provider: "openai", model: "actual", inputTokens: 20, outputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 2, costUsd: 2, costFromProvider: true },
			{ provider: "other", model: "actual", costUsd: 1 },
		]);
		expect(usage).toMatchObject({ reasoningTokens: 3, cacheWrite1hTokens: 3, totalObservedTokens: 48 });
		expect(byModel.reduce((sum, row) => sum + row.totalObservedTokens, 0)).toBe(usage.totalObservedTokens);
		expect(byModel.reduce((sum, row) => sum + (row.costUsd ?? 0), 0)).toBe(usage.costUsd);
	});

	it("保温和摘要计入总量，但不改变对话轮次与命中率，恢复后口径不变", () => {
		const manager = createTestSession();
		const reply = assistant("answer", { input: 100, output: 10, cacheRead: 100, cacheWrite: 0, total: 210, cost: 1, fromProvider: true });
		manager.appendMessage({ role: "user", content: "分析问题", timestamp: 1 });
		manager.appendMessage(reply);
		const baseline = summarizeSessionUsage(manager.getEntries());
		const warming = { ...reply.usage, input: 0, output: 1, cacheRead: 500, totalTokens: 501,
			cost: { ...reply.usage.cost, totalFromProvider: false } };
		manager.appendUsage("cache_warm", "openai", "gpt-test", warming);
		const followup = manager.appendMessage({ role: "user", content: "执行方案", timestamp: 3 });
		manager.appendCompaction({ summary: "已讨论方案", firstKeptEntryId: followup.id, tokensBefore: 210, usage: reply.usage });
		const restored = SessionManager.open(manager.getSessionFile());
		const result = summarizeSessionUsage(restored.getEntries());
		expect(result.cache).toEqual(baseline.cache);
		expect(result.byModel).toMatchObject([
			{ model: "gpt-test", totalObservedTokens: 711, costUsd: 2, costFromProvider: false },
			{ kind: "summary", totalObservedTokens: 210, costUsd: 1 },
		]);
		expect(result.usage).toMatchObject({
			costUsd: 3, costFromProvider: false, totalObservedTokens: 921, lastTurnTokens: 210,
			lastCostUsd: 1, lastCostFromProvider: true, averageTokensPerAssistantTurn: 210,
			cacheWarming: { requests: 1, tokens: 501, costUsd: 1 },
		});
	});
});

function assistant(text: string, usage: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number; cost: number; fromProvider?: boolean }): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-test",
		usage: {
			input: usage.input,
			output: usage.output,
			cacheRead: usage.cacheRead,
			cacheWrite: usage.cacheWrite,
			totalTokens: usage.total,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usage.cost,
				...(usage.fromProvider === undefined ? {} : { totalFromProvider: usage.fromProvider }) },
		},
		stopReason: "stop",
		timestamp: 2,
	};
}
