import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { describe, expect, it } from "vitest";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";
import { createTestSession } from "../../../helpers/session-manager.ts";
import { loadProvider } from "../../models/fixtures.ts";
import { summarizeSessionUsage } from "../../../../src/harness/observability/stats/usage.ts";

const temp = useTempDir("opi-stats-");
preserveEnv("PI_CODING_AGENT_DIR");

describe("stats collector", () => {
	it("空会话没有对话轮次、费用或命中率", () => {
		const { usage, turns, cache } = summarizeSessionUsage([]);
		expect(turns).toBeNull();
		expect(usage.costUsd).toBeUndefined();
		expect(cache).toEqual({});
	});

	it("中断的请求缺少用量时只累计已知费用，不计算轮均费用", () => {
		const manager = createTestSession();
		manager.appendMessage({ role: "user", content: "分析问题", timestamp: 1 });
		manager.appendMessage({ ...assistant("", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }), stopReason: "aborted" });
		manager.appendMessage({ role: "user", content: "继续", timestamp: 3 });
		manager.appendMessage(assistant("回答", { input: 100, output: 10, cacheRead: 100, cacheWrite: 0, total: 210, cost: 1 }));
		const { usage, turns } = summarizeSessionUsage(manager.getEntries());
		expect(usage.costUsd).toBe(1);
		expect(turns?.last.costUsd).toBe(1);
		expect(turns?.average.costUsd).toBeUndefined();
	});

	it("汇总对话用量和命中率，服务商明确报告免费的轮次计入平均费用", () => {
		const manager = createTestSession();
		manager.appendMessage({ role: "user", content: "分析问题", timestamp: 1 });
		manager.appendMessage(assistant("a1", { input: 1000, output: 200, cacheRead: 3000, cacheWrite: 500, total: 4700, cost: 0, fromProvider: true }));
		manager.appendMessage({ role: "user", content: "比较方案", timestamp: 3 });
		manager.appendMessage(assistant("a2", { input: 2000, output: 300, cacheRead: 6000, cacheWrite: 1000, total: 9300, cost: 0.02, fromProvider: true }));
		const { usage, cache, turns } = summarizeSessionUsage(manager.getEntries());

		expect(usage).toMatchObject({
			inputTokens: 3000,
			outputTokens: 500,
			cacheReadTokens: 9000,
			cacheWriteTokens: 1500,
			totalObservedTokens: 14000,
			costUsd: 0.02, costFromProvider: true,
		});
		expect(turns).toEqual({
			last: { tokens: 9300, costUsd: 0.02, costFromProvider: true },
			average: { tokens: 7000, costUsd: 0.01, costFromProvider: true },
		});
		expect(cache.latestHitRate).toBeCloseTo(66.666, 2);
		expect(cache.totalHitRate).toBeCloseTo(66.666, 2);
		expect(cache.readWriteRatio).toBe(6);
	});

	it("重开会话区分免费对话模型和未定价的标题模型", async () => {
		process.env.PI_CODING_AGENT_DIR = temp.path;
		const { runtime } = await loadProvider(temp.path, {
			models: [{ id: "free", cost: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 } }, { id: "title" }],
			modelOverrides: { free: { cost: { output: 0 } } },
		});
		const manager = createTestSession();
		const reply = assistant("回答", { input: 92, output: 138, cacheRead: 0, cacheWrite: 0, total: 230, cost: 0 });
		manager.appendMessage({ role: "user", content: "分析问题", timestamp: 1 });
		manager.appendMessage({ ...reply, provider: "gateway", model: "free" });
		manager.appendUsage("auto_title", "gateway", "title", reply.usage);
		const { byModel, turns } = summarizeSessionUsage(SessionManager.open(manager.getSessionFile()).getEntries(), runtime);
		expect(byModel.map(row => row.costUsd)).toEqual([0, undefined]);
		expect(turns?.average.costUsd).toBe(0);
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
		expect(result.turns).toEqual(baseline.turns);
		expect(result.byModel).toMatchObject([
			{ model: "gpt-test", totalObservedTokens: 711, costUsd: 2, costFromProvider: false },
			{ kind: "summary", totalObservedTokens: 210, costUsd: 1 },
		]);
		expect(result.usage).toMatchObject({
			costUsd: 3, costFromProvider: false, totalObservedTokens: 921,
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
