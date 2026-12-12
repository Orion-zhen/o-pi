import { visibleWidth } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { UsageService } from "../../src/harness/models/usage/service.ts";
import { usageReport } from "../gui/frontend/features/reports/report-fixtures.ts";
import { cwd, host, screen, shown, terminal } from "./helpers.ts";

it("/usage 展示剩余额度、重置卡和余额，缩窄终端后仍可逐项查看", async () => {
	const snapshot = structuredClone(usageReport);
	for (const provider of snapshot.providers) {
		if (provider.kind === "plan" && provider.id === "openai-codex") {
			for (const window of provider.windows) window.sectionLabel = "Plan quota";
		}
		if (provider.kind === "balance") {
			provider.isAvailable = false;
			provider.balances.push({ currency: "USD", total: "-0.0010", toppedUp: "-0.0010", granted: "0.0000" });
		}
	}
	using load = vi.spyOn(UsageService.prototype, "load").mockResolvedValue(snapshot);
	terminal.height = 60;
	await host.start(cwd);
	await shown("就绪");
	terminal.type("/usage\r");
	await shown("╭─ 用量");
	expect(load).toHaveBeenCalledOnce();
	const rows = screen();
	const text = rows.join("\n");
	expect(text).toContain("Claude  ·  Max");
	const first = rows.findIndex(row => row.includes("5 小时"));
	expect(rows[first]).toMatch(/5 小时 +剩余 65% +重置时间/);
	expect(rows[first + 1]).toMatch(/━+─+ +2026.09.15 20:00/);
	expect(rows[first + 3]).toMatch(/每周 +剩余 8% +重置时间/);
	expect(rows[first + 4]).toMatch(/━+─+ +2026.09.20 08:00/);
	expect(rows[first + 6]).toMatch(/额外额度 +用量暂不可用 +重置时间/);
	expect(rows[first + 7]).toContain("未提供");
	const windows = rows.filter(row => row.includes("重置时间"));
	expect(windows).toHaveLength(4);
	const offsets = windows.map(row => visibleWidth(row.slice(0, row.indexOf("重置时间"))));
	expect(new Set(offsets).size).toBe(1);
	expect(text).toContain("Plan quota · 每周");
	expect(text).toContain("剩余 0%");
	expect(text).toMatch(/计费模式 +订阅/);
	expect(text).toMatch(/重置额度 +3 次可用/);
	expect(text).toMatch(/状态 +发放时间 +到期时间 +距到期/);
	expect(text).toMatch(/可用 +2026.08.22 08:02 +2026.09.21 08:02 +5 天 14 小时/);
	expect(text).not.toContain("credit-1");
	expect(text).toContain("查询超时，请稍后重试");
	expect(text).toMatch(/可用余额 +充值余额 +赠金余额/);
	expect(text).toMatch(/CNY 12\.3456 +CNY 10\.0000 +CNY 2\.3456/);
	expect(text).toContain("余额不足，暂不可调用 API");
	expect(text).toMatch(/快照时间 2026.09.15 18:00 · Asia\/Shanghai/);

	terminal.width = 80;
	terminal.resize();
	await expect.poll(() => screen().find(row => row.includes("Claude  ·  Max"))).toMatch(/│ Claude  ·  Max/);
	expect(screen().join("\n")).toMatch(/状态 +发放时间 +到期时间 +距到期/);

	terminal.width = 38;
	terminal.resize();
	await shown("PgUp/Dn");
	expect(screen().join("\n")).toMatch(/发放时间 +2026.08.22 08:02/);
	terminal.input("\x1b[6~");
	await shown("Asia/Shanghai");
	expect(screen().join("\n")).toMatch(/可用余额 +USD -0\.0010/);
	terminal.input("\x1b[5~");
	await shown("剩余 65%");
});

it.each([
	{ availableCount: 2, credits: undefined, message: "服务商未提供重置额度明细" },
	{ availableCount: 0, credits: [], message: "暂无重置额度记录" },
])("/usage refresh 保留 HTTP 错误和重置额度摘要，区分 $message", async ({ availableCount, credits, message }) => {
	using load = vi.spyOn(UsageService.prototype, "load").mockResolvedValue({ ...usageReport, providers: [
		{ id: "openai-codex", name: "Codex", kind: "plan", plan: "Pro", windows: [], details: [], resetCredits: { availableCount, credits } },
		{ id: "deepseek", name: "DeepSeek", kind: "error", error: { code: "http", httpStatus: 403 } },
	] });
	await host.start(cwd);
	await shown("就绪");
	terminal.type("/usage refresh\r");
	await shown(message);
	expect(load).toHaveBeenCalledWith(expect.anything(), true);
	expect(screen().join("\n")).toContain(availableCount + " 次可用");
	expect(screen().join("\n")).toContain("HTTP 403");
});

it("重置卡展示原始状态和到期信息，过期卡不标为可用", async () => {
	const grantedAt = "2026-09-01T00:00:00Z";
	using load = vi.spyOn(UsageService.prototype, "load").mockResolvedValue({ ...usageReport, providers: [
		{ id: "openai-codex", name: "Codex", kind: "plan", plan: "Pro", windows: [], details: [],
			resetCredits: { availableCount: 1, credits: [
				{ id: "expired", status: "available", grantedAt, expiresAt: "2026-09-15T09:00:00Z" },
				{ id: "used", status: "consumed", grantedAt, expiresAt: undefined },
				{ id: "active", status: "available", grantedAt, expiresAt: undefined },
			] } },
	] });
	await host.start(cwd);
	await shown("就绪");
	terminal.type("/usage\r");
	await shown("已到期");
	expect(load).toHaveBeenCalledOnce();
	const text = screen().join("\n");
	expect(text).toMatch(/不可用 +2026.09.01 08:00 +2026.09.15 17:00 +已到期/);
	expect(text).toMatch(/consumed +2026.09.01 08:00 +无到期时间/);
	expect(text).toMatch(/ 可用 +2026.09.01 08:00 +无到期时间/);
});
