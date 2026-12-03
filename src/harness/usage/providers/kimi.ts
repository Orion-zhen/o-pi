import type { AuthResult } from "@earendil-works/pi-ai";
import { optionalDate, optionalNumber, optionalRecord, providerItems, requiredPositiveNumber, requireRecord, SEVEN_DAYS_MINS, windowLabel } from "../fields.ts";
import type { PlanUsage, UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const kimi = {
	id: "kimi-coding", name: "Kimi", auth: "oauth", url: "https://api.kimi.com/coding/v1/usages", parse: parseUsage,
	token({ headers }: AuthResult["auth"]) {
		const header = headers?.Authorization;
		return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
	},
} as const;

function parseUsage(usage: Record<string, unknown>): PlanUsage {
	const windows: UsageWindow[] = [];
	for (const raw of providerItems(usage.limits)) {
		const limit = requireRecord(raw);
		const window = optionalRecord(limit.window);
		if (window?.timeUnit !== "TIME_UNIT_MINUTE") continue;
		const minutes = requiredPositiveNumber(window.duration);
		windows.push(kimiWindow(minutes, requireRecord(limit.detail)));
		break;
	}
	const weekly = optionalRecord(usage.usage);
	if (weekly) windows.push(kimiWindow(SEVEN_DAYS_MINS, weekly));
	return planUsage(windows);
}

function kimiWindow(minutes: number, detail: Record<string, unknown>): UsageWindow {
	const used = decimalNumber(detail.used), limit = decimalNumber(detail.limit);
	return usageWindow(windowLabel(minutes), minutes, { used, limit }, optionalDate(detail.resetTime));
}

function decimalNumber(value: unknown): number | undefined {
	return optionalNumber(typeof value === "string" && value.trim() !== "" ? Number(value) : value);
}
