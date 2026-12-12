import { act, createElement } from "react";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StatsReport } from "../../../../../src/gui/frontend/features/reports/stats-report.tsx";
import { ModelUsage } from "../../../../../src/gui/frontend/features/reports/stats-usage.tsx";
import { UsageReport } from "../../../../../src/gui/frontend/features/reports/usage-report.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/tooltip.tsx";
import { TelemetryReport } from "../../../../../src/gui/frontend/features/reports/telemetry-report.tsx";
import { createLiveTelemetryReport } from "../../../../../src/harness/observability/telemetry/report/live.ts";
import { statsReport, telemetryReport, usageReport } from "./report-fixtures.ts";

const usageActions = {
	disabled: false,
	onRefresh: async () => {},
	onUse: async () => ({ outcome: "reset" as const, refreshed: true }),
};
const documentOf = (element: Parameters<typeof renderToStaticMarkup>[0]) => parseHTML(renderToStaticMarkup(createElement(TooltipProvider, null, element))).document;

describe("报告指标切换", () => {
	const render = useReactFixture();
	beforeEach(() => {
		vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
		vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	});

	it("模型默认按 Token 排序，切换费用后未定价模型排在最后且不显示为免费", async () => {
		await render(createElement(ModelUsage, { models: [...statsReport.byModel, {
			kind: "model", provider: "local", model: "qwen", inputTokens: 59000, outputTokens: 1000,
			cacheReadTokens: 0, cacheWriteTokens: 0, totalObservedTokens: 60000,
		}] }));
		const rows = () => Array.from(document.querySelectorAll("button[aria-expanded]"), row => row.textContent);
		expect(rows()[0]).toContain("local/qwen");
		const cost = document.querySelector<HTMLButtonElement>('[role="radio"][value="cost"]');
		if (!cost) throw new Error("找不到费用指标");
		await act(async () => cost.click());
		const [priced, unknown] = rows();
		expect(priced).toContain("anthropic/Claude Sonnet");
		expect(priced).toContain("$0.245");
		expect(unknown).toContain("暂无数据");
	});

	it("查看工具成功率，按错误次数重新排序后保持详情展开", async () => {
		await render(createElement(TelemetryReport, { value: telemetryReport }));
		expect(document.querySelector(".report-metrics")?.textContent).toContain("66.7%");
		const tools = document.querySelector('[aria-label="工具表现"]');
		const edit = tools?.querySelector<HTMLButtonElement>('button:has([aria-label="edit"])');
		const errors = tools?.querySelector<HTMLButtonElement>('[role="radio"][value="errors"]');
		if (!tools || !edit || !errors) throw new Error("找不到 edit 或错误次数");
		expect(tools.querySelector("button[aria-expanded]")?.textContent).toContain("read");
		await act(async () => edit.click());
		await act(async () => errors.click());
		const first = tools.querySelector("button[aria-expanded]");
		expect(first?.textContent).toContain("edit");
		expect(first?.getAttribute("aria-expanded")).toBe("true");
	});
});

describe("报告数据呈现", () => {
	it("会话统计区分上下文占比、缓存命中率和工具输出占比", () => {
		const doc = documentOf(createElement(StatsReport, { value: statsReport }));
		expect(doc.querySelector(".report-intro h2")?.textContent).toBe("anthropic/Claude Sonnet:high");
		expect(doc.querySelector('[aria-label="上下文占用"]')?.textContent).toBe("25%");
		expect(doc.querySelector('[aria-label="上下文窗口"]')?.textContent).toContain("总容量 200,000 Token");
		const totals = doc.querySelector('[aria-label="用量与费用"]')?.textContent;
		expect(totals).toContain("累计 Token50,000");
		expect(totals).toContain("估算费用$0.245");
		expect(doc.querySelector('[aria-label="对话累计缓存命中率"]')?.getAttribute("value")).toBe("80");
		expect(doc.querySelector('[aria-label="工具输出"]')?.getAttribute("value")).toBe("50");
	});

	it("首次保温前显示计划和成本判断，细分用量保留零值，隐藏未报告的项", () => {
		const doc = documentOf(createElement(StatsReport, { value: {
			...statsReport, usage: { ...statsReport.usage, reasoningTokens: 0, cacheWrite1hTokens: 25 },
			warming: { mode: "idle", state: "scheduled", nextWarmAt: 1800000000000, decision: {
				action: "warm", economicsAvailable: true, warmCost: 0.02, missCost: 0.8, expectedSavings: 0.1, phase: "idle", continuationProbability: 0.15,
			} },
		} }));
		const facts = Object.fromEntries([...doc.querySelectorAll(".report-facts dt")].map(node => [node.textContent, node.nextElementSibling?.textContent]));
		expect(facts).toMatchObject({
			当前状态: "已计划", 下次刷新: expect.any(String), 单次预计成本: "$0.02", 预计净节省: "$0.10",
			"输出中的推理 Token": "0", "1 小时缓存写入 Token": "25", 工具结果数: "24",
		});
		expect(facts).not.toHaveProperty("输出中的图像 Token");
		expect(facts).not.toHaveProperty("累计刷新");
	});

	it("缺失的上下文用量不伪装为零占用", () => {
		const doc = documentOf(createElement(StatsReport, { value: { ...statsReport, context: { confidence: "estimated", items: [] } } }));
		expect(doc.querySelector('[aria-label="上下文占用"]')).toBeNull();
	});

	it("套餐显示剩余额度，区分耗尽、未知窗口和查询失败", () => {
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value: usageReport }));
		expect(doc.querySelector('[aria-label="5 小时"]')?.getAttribute("value")).toBe("65");
		expect(doc.querySelector('[aria-label="Codex"] header')?.textContent).toBe("CodexPro");
		expect(doc.querySelector('[aria-label="Codex"] meter')?.getAttribute("value")).toBe("0");
		expect(doc.querySelector('[aria-label="额外额度"]')).toBeNull();
		expect(doc.querySelector('[aria-label="Kimi"] [role="alert"]')?.textContent).toBe("查询超时，请稍后重试。");
		expect(doc.querySelectorAll(".reset-credits li")).toHaveLength(3);
	});

	it("未提供套餐名称时标题只显示服务商，保留额度窗口", () => {
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value: { ...usageReport, providers: [{
			id: "opencode-go", name: "OpenCode Go", kind: "plan", plan: undefined, details: [],
			windows: [{ label: "Week", usedPercent: 30, windowDurationMins: 10080, resetsAt: undefined }],
		}] } }));
		const card = doc.querySelector('[aria-label="OpenCode Go"]');
		expect(card?.querySelector("header")?.textContent).toBe("OpenCode Go");
		expect(card?.querySelector("meter")?.getAttribute("value")).toBe("70");
	});

	it("重置卡缺少 ID 时只展示，已过期或已消费时禁用按钮", () => {
		const value = { ...usageReport, providers: usageReport.providers.map((provider) => provider.id === "openai-codex" && provider.kind === "plan" ? {
			...provider, resetCredits: { availableCount: 1, credits: [
				{ id: "available", status: "available", grantedAt: "2025-12-01T00:00:00Z", expiresAt: undefined },
				{ id: undefined, status: "available", grantedAt: "2025-12-01T00:00:00Z", expiresAt: undefined },
				{ id: "expired", status: "available", grantedAt: "2025-12-01T00:00:00Z", expiresAt: "2026-01-01T00:00:00Z" },
				{ id: "consumed", status: "consumed", grantedAt: "2025-12-01T00:00:00Z", expiresAt: undefined },
			] },
		} : provider) };
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value }));
		const buttons = Array.from(doc.querySelectorAll(".reset-credit-use"));
		expect(buttons).toHaveLength(3);
		expect(buttons.every((button) => !button.hasAttribute("title"))).toBe(true);
		expect(buttons.map((button) => button.hasAttribute("disabled"))).toEqual([false, true, true]);
	});

	it("DeepSeek 显示原始余额和分项，不显示套餐进度", () => {
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value: usageReport }));
		const card = doc.querySelector('[aria-label="DeepSeek"]');
		expect(card?.querySelector("header")?.textContent).toBe("DeepSeekAPI 余额");
		expect(Array.from(card?.querySelectorAll("dt") ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent])).toEqual([
			["可用余额", "CNY 12.3456"],
			["充值余额", "CNY 10.0000"],
			["赠金余额", "CNY 2.3456"],
		]);
		expect(card?.querySelector("meter")).toBeNull();
		expect(card?.textContent).not.toMatch(/套餐名称未提供|额度窗口/);
	});

	it("按返回币种显示多份余额，并提示余额不足", () => {
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value: { ...usageReport, providers: [{
			id: "deepseek", name: "DeepSeek", kind: "balance", isAvailable: false, balances: [
				{ currency: "CNY", total: "0.00", granted: "0.00", toppedUp: "0.00" },
				{ currency: "USD", total: "-0.00001", granted: "0", toppedUp: "-0.00001" },
			],
		}] } }));
		expect(Array.from(doc.querySelectorAll(".report-metric dd"), (element) => element.textContent)).toEqual(["CNY 0.00", "USD -0.00001"]);
		expect(doc.querySelector('[role="status"]')?.textContent).toBe("余额不足，暂不可调用 API");
	});

	it("没有配置服务商时显示空状态", () => {
		const doc = documentOf(createElement(UsageReport, { ...usageActions, value: { ...usageReport, providers: [] } }));
		expect(doc.querySelector(".report-empty")?.textContent).toBe("暂无已配置的套餐或 API 余额服务。");
		expect(doc.querySelector(".report-section")).toBeNull();
		expect(doc.querySelector("meter")).toBeNull();
	});

	it("停用且没有调用时不显示虚构的成功率", () => {
		const value = createLiveTelemetryReport({ run_id: "run-test", session_id: "session-test", enabled: false, pending_calls: 0, records: [] });
		const doc = documentOf(createElement(TelemetryReport, { value }));
		expect(doc.querySelector(".report-metrics")?.textContent).not.toContain("%");
		const details = doc.querySelector('[aria-label="采集详情"]')?.textContent;
		expect(details).toContain("session-test");
		expect(details).toContain("run-test");
		expect(doc.querySelector("meter")).toBeNull();
	});
});
