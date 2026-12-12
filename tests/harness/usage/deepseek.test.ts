import { afterEach, expect, it, vi } from "vitest";
import { usageCommand, usageContext } from "./fixtures.ts";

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
	const notify = vi.fn<(message: string, type?: string) => void>();
	const ctx = { ...context, mode: "gui", ui: { notify } };
	const usage = usageCommand();
	await usage("", ctx);
	const first = notify.mock.calls[0]?.[0];
	expect(first).toContain("Available balance: CNY 12.3456");
	expect(first).toContain("Available balance: USD 0.0000");
	vi.advanceTimersByTime(59_000);
	await usage("", ctx);
	expect(notify).toHaveBeenLastCalledWith(first, "info");
	expect(fetch).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/user/balance", expect.objectContaining({
		headers: expect.objectContaining({ Authorization: "Bearer balance-key" }),
	}));

	await Promise.all([usage("refresh", ctx), usage("refresh", ctx)]);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Available balance: CNY -0.0001"), "info");
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Insufficient balance for API calls."), "info");
	vi.advanceTimersByTime(60_000);
	await usage("", ctx);
	expect(fetch).toHaveBeenCalledTimes(3);
});
