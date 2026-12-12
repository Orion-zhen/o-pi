import { epochDate, invalidResponse, optionalNumber, providerItems, requiredNumber, requireRecord, SEVEN_DAYS_MINS, windowLabel } from "../fields.ts";
import { UsageRequestError, type PlanUsage, type UsageWindow } from "../types.ts";
import { planUsage, usageWindow } from "../windows.ts";

export const minimax = {
	id: "minimax", name: "MiniMax", auth: "apiKey", url: "https://www.minimax.io/v1/token_plan/remains", parse: parseUsage,
} as const;
export const minimaxCn = {
	...minimax, id: "minimax-cn", name: "MiniMax CN", url: "https://www.minimax.cn/v1/token_plan/remains",
} as const;

function parseUsage(usage: Record<string, unknown>): PlanUsage {
	const code = requireRecord(usage.base_resp).status_code;
	if (typeof code !== "number") invalidResponse();
	if (code !== 0) throw new UsageRequestError(code === 1004 ? "auth" : "request_failed");

	// general 是套餐共享额度，不能把视频等模型的条目与它相加。
	const general = providerItems(usage.model_remains).map(requireRecord).find(item => item.model_name === "general");
	if (!general) invalidResponse();
	const windows: UsageWindow[] = [];
	for (const [prefix, end, minutes] of [
		["current_interval", "end_time", 300], ["current_weekly", "weekly_end_time", SEVEN_DAYS_MINS],
	] as const) {
		const status = general[`${prefix}_status`];
		const remaining = general[`${prefix}_remaining_percent`];
		if (status === 3 || (prefix === "current_interval" && status == null && remaining == null)) continue;
		const endMs = optionalNumber(general[end]);
		const reset = endMs !== undefined && endMs > 0 ? epochDate(endMs) : undefined;
		windows.push(usageWindow(windowLabel(minutes), minutes, { remainingPercent: requiredNumber(remaining) }, reset));
	}
	return planUsage(windows);
}
