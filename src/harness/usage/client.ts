import { getUsageHeaders, type UsageContext } from "./auth.ts";
import { fetchCodexUsage } from "./codex.ts";
import {
	clampPercent, displayString, formatNumber, invalidResponse, MAX_LABEL_LENGTH, MAX_PROVIDER_ITEMS, optionalDate,
	optionalNumber, optionalPercent, optionalRecord, providerItems, requiredPercent, requiredPositiveNumber,
	requireRecord, SEVEN_DAYS_MINS, windowLabel,
} from "./fields.ts";
import { requestJson, requestOptionalJson, UsageHttpError, type JsonRequestContext } from "./request.ts";
import {
	UsageRequestError, type BalanceUsage, type PlanUsage, type UsageBalance, type UsageDetail, type UsageProviderError,
	type UsageProviderId, type UsageSnapshot, type UsageWindow,
} from "./types.ts";

/** 并发查询已配置的服务商，单家失败不影响其余结果。 */
export async function collectUsageSnapshot(context: UsageContext): Promise<UsageSnapshot> {
	const generatedAt = new Date().toISOString();
	const { signal } = context;
	async function collect<Id extends UsageProviderId, Data extends PlanUsage | BalanceUsage>(
		id: Id, name: string, fetchUsage: (request: JsonRequestContext) => Promise<Data>,
	) {
		try {
			const headers = await getUsageHeaders(context, id);
			if (headers === undefined) return undefined;
			return { id, name, ...await fetchUsage({ headers, signal }) };
		} catch (error) {
			if (error instanceof UsageRequestError && error.code === "aborted") throw error;
			return { id, name, kind: "error" as const, error: toProviderError(error) };
		}
	}
	const providers = await Promise.all([
		collect("anthropic", "Claude", fetchAnthropicUsage),
		collect("openai-codex", "Codex", fetchCodexUsage),
		collect("kimi-coding", "Kimi", fetchKimiUsage),
		collect("xai", "Grok", fetchXaiUsage),
		collect("deepseek", "DeepSeek", fetchDeepSeekBalance),
	]);
	return {
		generatedAt,
		timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		providers: providers.filter(provider => provider !== undefined),
	};
}

function toProviderError(error: unknown): UsageProviderError {
	if (error instanceof UsageHttpError) return { code: "http", httpStatus: error.status };
	if (error instanceof UsageRequestError) {
		const { code } = error;
		if (code === "auth" || code === "timeout" || code === "response_too_large" || code === "invalid_response") return { code };
	}
	return { code: "request_failed" };
}

async function fetchAnthropicUsage(request: JsonRequestContext): Promise<PlanUsage> {
	const usage = await requestJson("https://api.anthropic.com/api/oauth/usage", request);
	const windows: UsageWindow[] = [];
	for (const [label, raw, minutes] of [
		["Session (5h)", usage.five_hour, 300], ["Week (all models)", usage.seven_day, SEVEN_DAYS_MINS],
	] as const) {
		const window = optionalRecord(raw);
		if (!window) continue;
		windows.push({
			label,
			usedPercent: optionalPercent(window.utilization),
			windowDurationMins: minutes,
			resetsAt: optionalDate(window.resets_at)?.toISOString(),
		});
	}
	for (const raw of providerItems(usage.limits)) {
		const limit = requireRecord(raw);
		if (limit.kind !== "weekly_scoped") continue;
		const scope = optionalRecord(limit.scope);
		const model = optionalRecord(scope?.model);
		const modelName = displayString(model?.display_name, MAX_LABEL_LENGTH);
		if (modelName === undefined) continue;
		windows.push({
			label: `Week (${modelName})`, usedPercent: requiredPercent(limit.percent),
			windowDurationMins: SEVEN_DAYS_MINS, resetsAt: optionalDate(limit.resets_at)?.toISOString(),
		});
	}
	return { kind: "plan", plan: undefined, windows, details: anthropicDetails(usage.extra_usage) };
}

function anthropicDetails(raw: unknown): UsageDetail[] {
	const extra = optionalRecord(raw);
	if (!extra) return [];
	if (typeof extra.is_enabled !== "boolean") invalidResponse();
	const used = optionalNumber(extra.used_credits);
	const limit = optionalNumber(extra.monthly_limit);
	if (used === undefined || limit === undefined) return [];
	const currency = displayString(extra.currency, 12);
	const amount = `${currency === undefined ? "" : `${currency} `}${formatNumber(used)} / ${formatNumber(limit)}`;
	return [{ label: "Extra usage", value: extra.is_enabled ? amount : `disabled (${amount} spent)` }];
}

async function fetchKimiUsage(request: JsonRequestContext): Promise<PlanUsage> {
	const usage = await requestJson("https://api.kimi.com/coding/v1/usages", request);
	const windows: UsageWindow[] = [];
	for (const raw of providerItems(usage.limits)) {
		const limit = requireRecord(raw);
		const window = optionalRecord(limit.window);
		if (window?.timeUnit !== "TIME_UNIT_MINUTE") continue;
		const minutes = requiredPositiveNumber(window.duration);
		windows.push(kimiWindow(windowLabel(minutes), minutes, requireRecord(limit.detail)));
		break;
	}
	const weekly = optionalRecord(usage.usage);
	if (weekly) windows.push(kimiWindow("Week", SEVEN_DAYS_MINS, weekly));
	return { kind: "plan", plan: undefined, windows, details: [] };
}

function kimiWindow(label: string, windowDurationMins: number, detail: Record<string, unknown>): UsageWindow {
	const used = decimalNumber(detail.used);
	const limit = decimalNumber(detail.limit);
	return {
		label, windowDurationMins,
		usedPercent: used === undefined || limit === undefined || limit <= 0 ? undefined : clampPercent(used / limit * 100),
		resetsAt: optionalDate(detail.resetTime)?.toISOString(),
	};
}

function decimalNumber(value: unknown): number | undefined {
	return optionalNumber(typeof value === "string" && value.trim() !== "" ? Number(value) : value);
}

async function fetchXaiUsage(request: JsonRequestContext): Promise<PlanUsage> {
	const [billing, settings] = await Promise.all([
		requestJson("https://cli-chat-proxy.grok.com/v1/billing?format=credits", request),
		requestOptionalJson("https://cli-chat-proxy.grok.com/v1/settings", request),
	]);
	const plan = displayString(settings?.subscription_tier_display, MAX_LABEL_LENGTH);
	const windows: UsageWindow[] = [];
	const details: UsageDetail[] = [];
	const config = optionalRecord(billing.config);
	if (!config) return { kind: "plan", plan, windows, details };

	const period = optionalRecord(config.currentPeriod);
	const periodStart = optionalDate(period?.start);
	const periodEnd = optionalDate(period?.end);
	const usedPercent = optionalPercent(config.creditUsagePercent);
	if (period || usedPercent !== undefined) {
		windows.push({
			label: xaiPeriodLabel(period?.type), usedPercent,
			windowDurationMins: durationMinutes(periodStart, periodEnd),
			resetsAt: periodEnd?.toISOString(),
		});
	}
	const used = optionalNumber(optionalRecord(config.used)?.val);
	const limit = optionalNumber(optionalRecord(config.monthlyLimit)?.val);
	const start = optionalDate(config.billingPeriodStart);
	const end = optionalDate(config.billingPeriodEnd);
	if (period?.type !== "USAGE_PERIOD_TYPE_MONTHLY" && limit !== undefined && limit > 0) {
		windows.push({
			label: "Month (included allowance)",
			usedPercent: used === undefined ? undefined : clampPercent(used / limit * 100),
			windowDurationMins: durationMinutes(start, end),
			resetsAt: end?.toISOString(),
		});
	}
	if (used !== undefined) {
		const value = limit !== undefined && limit > 0
			? `${formatNumber(used)} / ${formatNumber(limit)} used`
			: `${formatNumber(used)} used; no limit reported`;
		details.push({ label: "Monthly included credits", value });
	}
	return { kind: "plan", plan, windows, details };
}

function xaiPeriodLabel(value: unknown): string {
	if (value == null) return "Included allowance";
	if (value === "USAGE_PERIOD_TYPE_WEEKLY") return "Week (included allowance)";
	if (value === "USAGE_PERIOD_TYPE_MONTHLY") return "Month (included allowance)";
	return invalidResponse();
}

function durationMinutes(start: Date | undefined, end: Date | undefined): number | undefined {
	if (!start || !end) return undefined;
	const duration = (end.getTime() - start.getTime()) / 60_000;
	if (duration < 0) invalidResponse();
	return duration;
}

async function fetchDeepSeekBalance(request: JsonRequestContext): Promise<BalanceUsage> {
	const usage = await requestJson("https://api.deepseek.com/user/balance", request);
	if (typeof usage.is_available !== "boolean" || !Array.isArray(usage.balance_infos)) invalidResponse();
	const balances = usage.balance_infos.slice(0, MAX_PROVIDER_ITEMS).map((raw: unknown): UsageBalance => {
		const balance = requireRecord(raw);
		if (balance.currency !== "CNY" && balance.currency !== "USD") invalidResponse();
		return {
			currency: balance.currency,
			total: requiredAmount(balance.total_balance),
			granted: requiredAmount(balance.granted_balance),
			toppedUp: requiredAmount(balance.topped_up_balance),
		};
	});
	return { kind: "balance", isAvailable: usage.is_available, balances };
}

function requiredAmount(value: unknown): string {
	if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH || !/^-?\d+(?:\.\d+)?$/u.test(value)) invalidResponse();
	return value;
}
