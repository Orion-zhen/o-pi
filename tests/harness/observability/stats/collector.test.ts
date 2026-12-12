import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { describe, expect, it } from "vitest";
import { collectTools } from "../../../../src/harness/observability/stats/collector.ts";
import { summarizeSessionUsage } from "../../../../src/harness/observability/stats/usage.ts";
import { assistantToolCall, toolResult, userMessage } from "./message-fixtures.ts";

describe("stats collector", () => {
	it("空会话不产生费用或命中率，最后一轮零用量清除当前命中率", () => {
		expect(summarizeSessionUsage([])).toEqual({
			usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 0 },
			cache: {}, byModel: [],
		});
		const { usage, cache } = summarizeSessionUsage(entries([
			assistant("cached", { input: 100, output: 10, cacheRead: 100, cacheWrite: 0, total: 210, cost: 1 }),
			assistant("empty", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }),
		]));
		expect(usage.costUsd).toBe(1);
		expect(usage).not.toHaveProperty("lastCostUsd");
		expect(summarizeSessionUsage(entries([assistant("free", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
			total: 2, cost: 0, fromProvider: true })])).usage).toMatchObject({ costUsd: 0, lastCostUsd: 0, costFromProvider: true, lastCostFromProvider: true });
		expect(cache).toEqual({ totalHitRate: 50 });
	});

	it("从 assistant usage 汇总 token、成本和 cache", () => {
		const messages: Message[] = [
			userMessage("hello"),
			assistant("a1", { input: 1000, output: 200, cacheRead: 3000, cacheWrite: 500, total: 4700, cost: 0.01, fromProvider: true }),
			assistant("a2", { input: 2000, output: 300, cacheRead: 6000, cacheWrite: 1000, total: 9300, cost: 0.02, fromProvider: true }),
		];

		const { usage, cache } = summarizeSessionUsage(entries(messages));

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
		const manager = SessionManager.inMemory();
		const reply = assistant("answer", { input: 10, output: 3, cacheRead: 2, cacheWrite: 1, total: 16, cost: 1, fromProvider: true });
		reply.usage = { ...reply.usage, reasoning: 1, imageOutput: 2, cacheWrite1h: 1 };
		manager.appendMessage({ ...reply, responseModel: "actual" });
		manager.appendMessage({ ...reply, provider: "other", model: "actual" });
		manager.appendUsage("auto_title", "openai", "actual", reply.usage);
		const { usage, byModel } = summarizeSessionUsage(manager.getEntries());
		expect(byModel).toMatchObject([
			{ provider: "openai", model: "actual", inputTokens: 20, outputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 2, costUsd: 2, costFromProvider: true },
			{ provider: "other", model: "actual", costUsd: 1 },
		]);
		expect(usage).toMatchObject({ reasoningTokens: 3, imageOutputTokens: 6, cacheWrite1hTokens: 3, totalObservedTokens: 48 });
		expect(byModel.reduce((sum, row) => sum + row.totalObservedTokens, 0)).toBe(usage.totalObservedTokens);
		expect(byModel.reduce((sum, row) => sum + (row.costUsd ?? 0), 0)).toBe(usage.costUsd);
	});

	it("保温和摘要计入总量，但不改变对话轮次与命中率，恢复后口径不变", () => {
		const manager = SessionManager.inMemory();
		const reply = assistant("answer", { input: 100, output: 10, cacheRead: 100, cacheWrite: 0, total: 210, cost: 1, fromProvider: true });
		const id = manager.appendMessage(reply).id;
		const baseline = summarizeSessionUsage(manager.getEntries());
		const warming = { ...reply.usage, input: 0, output: 1, cacheRead: 500, totalTokens: 501,
			cost: { ...reply.usage.cost, totalFromProvider: false } };
		manager.appendUsage("cache_warm", "openai", "gpt-test", warming);
		manager.appendCompaction({ summary: "summary", firstKeptEntryId: id, tokensBefore: 200, usage: reply.usage });
		const restored = SessionManager.inMemory(manager.getCwd(), manager.getEntries());
		for (const session of [manager, restored]) {
			const result = summarizeSessionUsage(session.getEntries());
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
		}
	});

	it("嵌套记录不重复计费，父工具聚合用量在恢复后只计入一次", () => {
		const manager = SessionManager.inMemory();
		const reply = assistant("summary", { input: 100, output: 10, cacheRead: 50, cacheWrite: 0, total: 160, cost: 1 });
		manager.appendMessage(reply);
		manager.appendMessage({
			role: "toolResult", toolCallId: "code", toolName: "codemode", isError: false, timestamp: 3,
			content: [{ type: "text", text: "2 generated images" }],
			usage: { input: 200, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 220,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 2 } },
			nestedCalls: { complete: true, calls: [
				{ id: "code/1", name: "image", status: "ok", arguments: { prompt: "first" } },
				{ id: "code/2", name: "image", status: "ok", arguments: { prompt: "second" } },
			] },
		});
		for (const session of [manager, SessionManager.inMemory(manager.getCwd(), manager.getEntries())]) {
			expect(summarizeSessionUsage(session.getEntries())).toMatchObject({
				byModel: [{ kind: "tool", costUsd: 2 }, { model: "gpt-test", costUsd: 1 }],
				usage: { inputTokens: 300, outputTokens: 30, cacheReadTokens: 50, totalObservedTokens: 380,
					costUsd: 3, lastCostUsd: 1, averageTokensPerAssistantTurn: 160 },
				cache: { latestHitRate: 50 / 150 * 100, totalHitRate: 50 / 150 * 100 },
			});
		}
	});

	it("从公开 message 内容统计工具调用和失败", () => {
		const messages: Message[] = [
			assistantToolCall("read", { path: "a.ts" }),
			toolResult("read", "content", false),
			assistantToolCall("bash", { cmd: "false" }),
			toolResult("bash", "failed", true),
		];

		const stats = collectTools(messages, 2, 4);

		expect(stats).toMatchObject({ activeCount: 2, totalCount: 4, calls: 2, results: 2, successes: 1, failures: 1 });
		expect(stats.byName).toEqual([
			{ name: "bash", calls: 1, failures: 1, outputChars: 6 },
			{ name: "read", calls: 1, outputChars: 7 },
		]);
	});
});

function entries(messages: Message[]) {
	const manager = SessionManager.inMemory();
	for (const message of messages) manager.appendMessage(message);
	return manager.getEntries();
}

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
