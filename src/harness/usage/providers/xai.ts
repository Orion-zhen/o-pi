import { displayString, formatNumber, invalidResponse, MAX_LABEL_LENGTH, optionalDate, optionalNumber, optionalRecord } from "../fields.ts";
import type { PlanUsage, UsageDetail, UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const xai = {
	id: "xai", name: "Grok", auth: "oauth", url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
	supplementUrl: "https://cli-chat-proxy.grok.com/v1/settings", parse: parseUsage,
	extraHeaders: () => ({ "X-XAI-Token-Auth": "xai-grok-cli" }),
} as const;

function parseUsage(billing: Record<string, unknown>, settings: Record<string, unknown> | undefined): PlanUsage {
	const plan = displayString(settings?.subscription_tier_display, MAX_LABEL_LENGTH);
	const windows: UsageWindow[] = [];
	const details: UsageDetail[] = [];
	const config = optionalRecord(billing.config);
	if (!config) return planUsage(windows, details, plan);

	const period = optionalRecord(config.currentPeriod);
	const periodStart = optionalDate(period?.start);
	const periodEnd = optionalDate(period?.end);
	const usedPercent = optionalNumber(config.creditUsagePercent);
	if (period || usedPercent !== undefined) {
		windows.push(usageWindow(periodLabel(period?.type), durationMinutes(periodStart, periodEnd), { usedPercent }, periodEnd));
	}
	const used = optionalNumber(optionalRecord(config.used)?.val);
	const limit = optionalNumber(optionalRecord(config.monthlyLimit)?.val);
	const start = optionalDate(config.billingPeriodStart);
	const end = optionalDate(config.billingPeriodEnd);
	if (period?.type !== "USAGE_PERIOD_TYPE_MONTHLY" && limit !== undefined && limit > 0) {
		windows.push(usageWindow("Month (included allowance)", durationMinutes(start, end), { used, limit }, end));
	}
	if (used !== undefined) {
		const value = limit !== undefined && limit > 0
			? `${formatNumber(used)} / ${formatNumber(limit)} used`
			: `${formatNumber(used)} used; no limit reported`;
		details.push({ label: "Monthly included credits", value });
	}
	return planUsage(windows, details, plan);
}

function periodLabel(value: unknown): string {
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
