import { displayString, formatNumber, invalidResponse, MAX_LABEL_LENGTH, optionalDate, optionalNumber, optionalRecord, providerItems, requiredNumber, requireRecord, SEVEN_DAYS_MINS } from "../fields.ts";
import type { PlanUsage, UsageDetail, UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const anthropic = {
	id: "anthropic", name: "Claude", auth: "oauth", url: "https://api.anthropic.com/api/oauth/usage", parse: parseUsage,
} as const;

function parseUsage(usage: Record<string, unknown>): PlanUsage {
	const windows: UsageWindow[] = [];
	for (const [label, raw, minutes] of [
		["Session (5h)", usage.five_hour, 300], ["Week (all models)", usage.seven_day, SEVEN_DAYS_MINS],
	] as const) {
		const window = optionalRecord(raw);
		if (window) windows.push(usageWindow(label, minutes, { usedPercent: optionalNumber(window.utilization) }, optionalDate(window.resets_at)));
	}
	for (const raw of providerItems(usage.limits)) {
		const limit = requireRecord(raw);
		if (limit.kind !== "weekly_scoped") continue;
		const scope = optionalRecord(limit.scope);
		const model = optionalRecord(scope?.model);
		const name = displayString(model?.display_name, MAX_LABEL_LENGTH);
		if (name === undefined) continue;
		windows.push(usageWindow(`Week (${name})`, SEVEN_DAYS_MINS, { usedPercent: requiredNumber(limit.percent) }, optionalDate(limit.resets_at)));
	}
	return planUsage(windows, extraUsage(usage.extra_usage));
}

function extraUsage(raw: unknown): UsageDetail[] {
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
