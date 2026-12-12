import type { PlanUsage, UsageDetail, UsageWindow } from "./types.ts";

type Meter = { usedPercent: number | undefined } | { remainingPercent: number } | { used: number | undefined; limit: number | undefined };

export function usageWindow(label: string, windowDurationMins: number | undefined, meter: Meter, reset: Date | undefined): UsageWindow {
	let percent: number | undefined;
	if ("usedPercent" in meter) percent = meter.usedPercent;
	else if ("remainingPercent" in meter) percent = 100 - meter.remainingPercent;
	else if (meter.used !== undefined && meter.limit !== undefined && meter.limit > 0) percent = meter.used / meter.limit * 100;
	return {
		label, windowDurationMins, usedPercent: percent === undefined ? undefined : Math.max(0, Math.min(100, percent)),
		resetsAt: reset?.toISOString(),
	};
}

export function planUsage(windows: UsageWindow[], details: UsageDetail[] = [], plan?: string): PlanUsage {
	return { kind: "plan", windows, details, plan };
}
