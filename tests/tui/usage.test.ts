import { expect, it, vi } from "vitest";
import { WorkspaceModels } from "../../src/harness/models/workspace-models.ts";
import { codexAuth } from "../harness/models/usage/fixtures.ts";
import { screen, shown, start, terminal, ui } from "./helpers.ts";

it("迟到的用量不会打断正在输入的会话名称", async () => {
	await start();
	const usage = Promise.withResolvers<"aborted">();
	using _query = vi.spyOn(ui.client, "query").mockReturnValueOnce(usage.promise);
	const pending = ui.submit("/usage refresh", "followUp");
	terminal.type("/name\r未保存的名称");
	await shown("未保存的名称");
	usage.resolve("aborted");
	await pending;
	terminal.type("\r");
	await expect.poll(() => ui.snapshot?.name).toBe("未保存的名称");
});

it("/usage 窄屏翻页查看余额，/usage refresh 查询余额失败时仍显示套餐额度", async () => {
	await start();
	using _auth = vi.spyOn(WorkspaceModels.prototype, "getAuth").mockImplementation(async provider => {
		if (provider === "openai-codex") return codexAuth;
		if (provider === "deepseek") return { source: "DEEPSEEK_API_KEY", auth: { apiKey: "fixture" } };
	});
	let balanceFailed = false;
	using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
		const url = String(input);
		if (url.endsWith("/usage")) return Response.json({
			plan_type: "pro",
			rate_limit: { primary_window: { used_percent: 35, limit_window_seconds: 18_000, reset_at: Math.floor(Date.now() / 1000) + 3600 } },
		});
		if (url.endsWith("/rate-limit-reset-credits")) return Response.json({ available_count: 1, credits: [
			{ id: "credit-1", status: "available", granted_at: "2026-09-01T00:00:00Z", expires_at: null },
		] });
		if (balanceFailed) return new Response(null, { status: 403 });
		return Response.json({ is_available: true, balance_infos: [
			{ currency: "CNY", total_balance: "12.3456", topped_up_balance: "10.0000", granted_balance: "2.3456" },
		] });
	});

	terminal.type("/usage\r");
	await shown("Plan quota · Session (5h)");
	const text = screen().join("\n");
	expect(text).toContain("剩余 65%");
	expect(text).toMatch(/重置额度 +1 次可用/);
	expect(text).toMatch(/CNY 12\.3456 +CNY 10\.0000 +CNY 2\.3456/);

	terminal.resize(38, 20);
	await shown("PgUp/Dn");
	expect(screen().join("\n")).not.toContain("CNY");
	terminal.input("\x1b[6~");
	await expect.poll(() => screen().join("\n")).toMatch(/可用余额 +CNY 12\.3456/);

	terminal.input("\x1b");
	terminal.resize(128, 32);
	balanceFailed = true;
	terminal.type("/usage refresh\r");
	await shown("HTTP 403");
	expect(screen().join("\n")).toContain("剩余 65%");
});
