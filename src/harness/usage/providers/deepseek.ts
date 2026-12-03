import { invalidResponse, MAX_LABEL_LENGTH, MAX_PROVIDER_ITEMS, requireRecord } from "../fields.ts";
import type { BalanceUsage, UsageBalance } from "../types.ts";

export const deepseek = {
	id: "deepseek", name: "DeepSeek", auth: "apiKey", url: "https://api.deepseek.com/user/balance", parse: parseBalance,
} as const;

function parseBalance(usage: Record<string, unknown>): BalanceUsage {
	if (typeof usage.is_available !== "boolean" || !Array.isArray(usage.balance_infos)) invalidResponse();
	const balances = usage.balance_infos.slice(0, MAX_PROVIDER_ITEMS).map((raw: unknown): UsageBalance => {
		const balance = requireRecord(raw);
		if (balance.currency !== "CNY" && balance.currency !== "USD") invalidResponse();
		return {
			currency: balance.currency, total: requiredAmount(balance.total_balance),
			granted: requiredAmount(balance.granted_balance), toppedUp: requiredAmount(balance.topped_up_balance),
		};
	});
	return { kind: "balance", isAvailable: usage.is_available, balances };
}

function requiredAmount(value: unknown): string {
	if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH || !/^-?\d+(?:\.\d+)?$/u.test(value)) invalidResponse();
	return value;
}
