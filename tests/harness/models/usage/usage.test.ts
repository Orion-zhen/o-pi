import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { requestJson } from "../../../../src/harness/models/usage/request.ts";
import { UsageService } from "../../../../src/harness/models/usage/service.ts";
import { codexAuth, usageContext } from "./fixtures.ts";

const context = usageContext({
	anthropic: { source: "OAuth", auth: { apiKey: "claude-token" } },
	"openai-codex": codexAuth,
	"kimi-coding": { source: "OAuth", auth: { headers: { Authorization: "Bearer kimi-token" } } },
	xai: { source: "OAuth", auth: { apiKey: "grok-token" } },
});
const claude = "https://api.anthropic.com/api/oauth/usage";
const codex = "https://chatgpt.com/backend-api/wham/usage";
const credits = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const kimi = "https://api.kimi.com/coding/v1/usages";
const grok = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const settings = "https://cli-chat-proxy.grok.com/v1/settings";
const responses: Record<string, unknown> = {
	[claude]: {
		five_hour: { utilization: 25 }, seven_day: { utilization: 50 },
		limits: [{ kind: "weekly_scoped", percent: 60, scope: { model: { display_name: "Sonnet" } } }],
		extra_usage: { is_enabled: true, used_credits: 12.34, monthly_limit: 50, currency: "USD" },
	},
	[codex]: {
		plan_type: "pro", rate_limit_reset_credits: { available_count: 1 },
		rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_at: 1_785_153_600 } },
		additional_rate_limits: [{ limit_name: "GPT-5.3-Codex-Spark", rate_limit: {
			primary_window: { used_percent: 40, limit_window_seconds: 3600, reset_at: 1_785_151_800 },
		} }],
	},
	[credits]: { available_count: 1, credits: [{ id: "card-1", status: "available", granted_at: "2026-07-12T00:00:00Z", expires_at: null }] },
	[kimi]: { limits: [{ window: { timeUnit: "TIME_UNIT_MINUTE", duration: 300 }, detail: { used: "1", limit: "4" } }] },
	[grok]: { config: { creditUsagePercent: 56, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" }, used: { val: 250 }, monthlyLimit: { val: 1000 } } },
	[settings]: { subscription_tier_display: "SuperGrok" },
};

afterEach(() => vi.restoreAllMocks());

it("/usage 查询已登录服务商的额度与重置卡", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => Response.json(responses[String(input)]));
	const { providers } = await new UsageService().load(context, false);
	expect(providers).toEqual(expect.arrayContaining([
		expect.objectContaining({ id: "anthropic", windows: expect.arrayContaining([expect.objectContaining({ label: "Week (Sonnet)", usedPercent: 60 })]),
			details: [{ label: "Extra usage", value: "USD 12.34 / 50" }] }),
		expect.objectContaining({ id: "openai-codex", windows: expect.arrayContaining([expect.objectContaining({ sectionLabel: "GPT-5.3-Codex-Spark quota" })]),
			resetCredits: { availableCount: 1, credits: [expect.objectContaining({ expiresAt: undefined })] } }),
		expect.objectContaining({ id: "kimi-coding", windows: [expect.objectContaining({ usedPercent: 25 })] }),
		expect.objectContaining({ id: "xai", plan: "SuperGrok", windows: [expect.objectContaining({ usedPercent: 56 }), expect.objectContaining({ label: "Month (included allowance)" })] }),
	]));
	for (const [url, headers] of [
		[codex, { "ChatGPT-Account-Id": "account-123", Authorization: `Bearer ${codexAuth.auth.apiKey}` }],
		[kimi, { Authorization: "Bearer kimi-token" }], [grok, { "X-XAI-Token-Auth": "xai-grok-cli" }],
	] as const) expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ headers: expect.objectContaining(headers) }));
});

it("Kimi 次数换算区分零用量与未知上限，保留独立重置时间", async () => {
	const resetTime = "2026-12-05T13:00:00+08:00";
	vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
		limits: [{ window: { timeUnit: "TIME_UNIT_MINUTE", duration: 90 }, detail: { used: "0", limit: "4", resetTime } }],
		usage: { used: "1", limit: "0" },
	}));
	const ctx = usageContext({ "kimi-coding": { source: "OAuth", auth: { headers: { Authorization: "Bearer kimi-token" } } } });
	const { providers } = await new UsageService().load(ctx, false);
	expect(providers).toEqual([expect.objectContaining({ id: "kimi-coding", windows: [
		{ label: "Session (90m)", usedPercent: 0, resetsAt: "2026-12-05T05:00:00.000Z" },
		{ label: "Week", usedPercent: undefined, resetsAt: undefined },
	] })]);
});

it.each([
	{ currentPeriod: { start: "invalid" } },
	{ currentPeriod: { start: "2026-12-05", end: "2026-12-04" } },
	{ billingPeriodStart: "2026-12-05", billingPeriodEnd: "2026-12-04", monthlyLimit: { val: 100 } },
])("Grok 拒绝无效日期和倒序额度周期：%j", async config => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async url => Response.json(url === grok ? { config } : responses[settings]));
	const ctx = usageContext({ xai: { source: "OAuth", auth: { apiKey: "grok-token" } } });
	const { providers } = await new UsageService().load(ctx, false);
	expect(providers).toMatchObject([{ id: "xai", kind: "error", error: { code: "invalid_response" } }]);
});

it("Codex 未返回档位时仍展示额度，不补写套餐名", async () => {
	const payload = { rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_at: 1_785_153_600 } } };
	vi.spyOn(globalThis, "fetch").mockImplementation(async url => Response.json(url === codex ? payload : responses[credits]));
	const { providers } = await new UsageService().load(usageContext({ "openai-codex": codexAuth }), false);
	expect(providers).toMatchObject([{ id: "openai-codex", plan: undefined, windows: [{ usedPercent: 20 }] }]);
});

it("隔离服务商错误，补充接口不可用时仍返回主接口的额度", async () => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async input => [claude, credits, settings].includes(String(input))
		? new Response("private upstream body", { status: 503 }) : Response.json(responses[String(input)]));
	const { providers } = await new UsageService().load(context, true);
	expect(providers.find(item => item.id === "anthropic")).toMatchObject({ kind: "error", error: { httpStatus: 503 } });
	expect(providers.find(item => item.id === "openai-codex")).toMatchObject({ resetCredits: { availableCount: 1, credits: undefined } });
	expect(providers.find(item => item.id === "xai")).toMatchObject({ windows: [{ label: "Week (included allowance)" }, { label: "Month (included allowance)" }] });
	expect(JSON.stringify(providers)).not.toMatch(/private upstream body|claude-token/);
});

it("仅配置订阅服务商的 API key 时，用量查询返回空列表且不请求 OAuth 端点", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应发送请求"));
	const ctx = usageContext({ anthropic: { source: "ANTHROPIC_API_KEY", auth: { apiKey: "key" } } });
	expect(await new UsageService().load(ctx, false)).toMatchObject({ providers: [] });
	expect(fetch).not.toHaveBeenCalled();
});

it("用量请求区分自身超时与响应过大，不取消调用方", async () => {
	const request = { signal: new AbortController().signal, headers: {} };
	vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
		await delay(1000, undefined, { signal: init?.signal ?? undefined });
		return Response.json({});
	}).mockResolvedValueOnce(new Response("x".repeat(1_048_577)));
	await expect(requestJson(claude, request, { timeoutMs: 1 })).rejects.toMatchObject({ code: "timeout" });
	await expect(requestJson(claude, request)).rejects.toMatchObject({ code: "response_too_large" });
	expect(request.signal.aborted).toBe(false);
});

it("用量查询取消会中断认证，不把取消当作单家认证失败", async () => {
	const controller = new AbortController();
	const ctx = usageContext({}, controller.signal);
	const auth = vi.spyOn(ctx.models, "getAuth").mockImplementation((_id, { signal }) =>
		new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })));
	const pending = new UsageService().load(ctx, false);
	controller.abort();
	await expect(pending).rejects.toMatchObject({ code: "aborted" });
	expect(auth).toHaveBeenCalledWith("anthropic", { signal: controller.signal });
});

it("等待重置卡明细时取消查询，不返回部分报告", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<void>();
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		if (String(input) !== credits) return Response.json(responses[String(input)]);
		const signal = init?.signal;
		if (!signal) throw new Error("缺少取消信号");
		started.resolve();
		return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
	});
	const result = new UsageService().load(usageContext({ "openai-codex": codexAuth }, controller.signal), false);
	await started.promise;
	controller.abort();
	await expect(result).rejects.toMatchObject({ code: "aborted" });
});
