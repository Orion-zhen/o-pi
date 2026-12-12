import { invalidResponse, optionalDate, requiredNumber, requireRecord, SEVEN_DAYS_MINS } from "../fields.ts";
import type { PlanUsage, UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const opencodeGo = {
	id: "opencode-go", name: "OpenCode Go", auth: "apiKey", url: "https://opencode.ai/inference/go/v1/usage", parse: parseUsage,
} as const;

function parseUsage(result: Record<string, unknown>): PlanUsage {
	const usage = requireRecord(result.usage);
	const windows: UsageWindow[] = [];
	const limited: string[] = [];
	for (const [key, label, minutes] of [
		["rolling", "Session (5h)", 300], ["weekly", "Week", SEVEN_DAYS_MINS], ["monthly", "Month", undefined],
	] as const) {
		const meter = requireRecord(usage[key]);
		if (meter.status === "rate-limited") limited.push(label);
		else if (meter.status !== "ok") invalidResponse();
		const reset = optionalDate(meter.resetsAt) ?? invalidResponse();
		windows.push(usageWindow(label, minutes, { usedPercent: requiredNumber(meter.percent) }, reset));
	}
	return planUsage(windows, limited.length ? [{ label: "Rate-limited", value: limited.join(", ") }] : []);
}
