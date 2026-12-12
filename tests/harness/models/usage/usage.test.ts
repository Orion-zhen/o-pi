import { afterEach, expect, it, vi } from "vitest";
import { UsageService } from "../../../../src/harness/models/usage/service.ts";
import { codexAuth, usageCommand, usageContext } from "./fixtures.ts";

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
		limits: [{ window: { timeUnit: "TIME_UNIT_MINUTE", duration: 300 }, detail: { used: "0", limit: "4", resetTime } }],
		usage: { used: "1", limit: "0" },
	}));
	const ctx = usageContext({ "kimi-coding": { source: "OAuth", auth: { headers: { Authorization: "Bearer kimi-token" } } } });
	const { providers } = await new UsageService().load(ctx, false);
	expect(providers).toMatchObject([{ id: "kimi-coding", windows: [
		{ label: "Session (5h)", usedPercent: 0, resetsAt: "2026-12-05T05:00:00.000Z" },
		{ label: "Week", usedPercent: undefined, resetsAt: undefined },
	] }]);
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

it("仅配置订阅服务商的 API key 时，/usage 显示空状态且不请求 OAuth 端点", async () => {
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应发送请求"));
	const notify = vi.fn();
	const ctx = { ...usageContext({ anthropic: { source: "ANTHROPIC_API_KEY", auth: { apiKey: "key" } } }), ui: { notify } };
	const show = vi.fn();
	const usage = usageCommand(show);
	await usage("--refresh", ctx);
	expect(notify).toHaveBeenLastCalledWith("Usage: /usage [refresh]", "warning");
	await usage("", ctx);
	expect(show).toHaveBeenCalledWith(expect.objectContaining({ providers: [] }));
	expect(fetch).not.toHaveBeenCalled();
});

it("等待重置卡明细时取消 /usage，通知取消而不是展示部分报告", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<void>();
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		if (String(input) !== credits) return Response.json(responses[String(input)]);
		const signal = init?.signal;
		if (!signal) throw new Error("缺少取消信号");
		started.resolve();
		return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
	});
	const show = vi.fn();
	const result = usageCommand(show)("", { ...usageContext({ "openai-codex": codexAuth }, controller.signal), ui: { notify() {} } });
	await started.promise;
	controller.abort();
	await result;
	expect(show).toHaveBeenCalledWith("aborted");
});
