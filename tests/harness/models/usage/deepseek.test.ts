import { afterEach, expect, it, vi } from "vitest";
import { UsageService } from "../../../../src/harness/models/usage/service.ts";
import { usageContext } from "./fixtures.ts";

const context = usageContext({ deepseek: { source: "DEEPSEEK_API_KEY", auth: { apiKey: "balance-key" } } });
function balance(available: boolean) {
	const amount = available ? "12.3456" : "-0.0001";
	return Response.json({ is_available: available, balance_infos: [
		{ currency: "CNY", total_balance: amount, granted_balance: "0", topped_up_balance: amount },
		{ currency: "USD", total_balance: "0.0000", granted_balance: "0", topped_up_balance: "0" },
	] });
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("/usage 保留余额的币种和精度，refresh 和缓存到期后重新查询", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(balance(true)).mockImplementation(async () => balance(false));
	const usage = new UsageService();
	const first = await usage.load(context, false);
	expect(first).toMatchObject({ providers: [{ isAvailable: true, balances: [{ currency: "CNY", total: "12.3456" }, { currency: "USD", total: "0.0000" }] }] });
	vi.advanceTimersByTime(59_000);
	expect(await usage.load(context, false)).toEqual(first);
	expect(fetch).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/user/balance", expect.objectContaining({
		headers: expect.objectContaining({ Authorization: "Bearer balance-key" }),
	}));

	const [refreshed] = await Promise.all([usage.load(context, true), usage.load(context, true)]);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(refreshed).toMatchObject({ providers: [{ isAvailable: false, balances: [{ currency: "CNY", total: "-0.0001" }, { currency: "USD" }] }] });
	vi.advanceTimersByTime(60_000);
	await usage.load(context, false);
	expect(fetch).toHaveBeenCalledTimes(3);
});
