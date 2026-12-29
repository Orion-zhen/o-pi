import { act, useState, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import type { UsageResetResult } from "../../../../../src/protocol/actions.ts";
import { UsageReport } from "../../../../../src/gui/frontend/features/reports/usage-report.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { click } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { usageReport } from "../../../../helpers/report-fixtures.ts";

const render = useReactFixture();
type Props = ComponentProps<typeof UsageReport>;
type Refresh = () => Promise<Props["value"]>;
function report(onUse: Props["onUse"], refresh: Refresh = async () => usageReport) {
	function View() {
		const [value, setValue] = useState<Props["value"]>(usageReport);
		return <UsageReport value={value} onUse={onUse} onRefresh={async () => setValue(await refresh())} disabled={false} />;
	}
	return render(<TooltipProvider><View /></TooltipProvider>);
}
const credit = () => document.querySelector<HTMLButtonElement>(".reset-credit-use");
const refreshButton = () => document.querySelector<HTMLButtonElement>(".usage-report-footer button");
const feedback = () => document.querySelector('.report-dashboard > .feedback:not([aria-hidden="true"])');
async function useCredit() {
	await click(credit());
	await click(credit());
}

it("快照、套餐窗口和重置卡按报告时区显示，时区变更后同步更新", async () => {
	const times = () => [".report-stamp time", ".usage-reset time", ".reset-credits time"].map(selector => document.querySelector(selector)?.textContent);
	await report(vi.fn(), async () => ({ ...usageReport, timeZone: "UTC" }));
	expect(times()).toEqual([expect.stringContaining("18:00"), expect.stringContaining("20:00"), expect.stringContaining("08:02")]);
	await click(refreshButton());
	expect(times()).toEqual([expect.stringContaining("10:00"), expect.stringContaining("12:00"), expect.stringContaining("00:02")]);
	expect(document.querySelector(".report-stamp")?.textContent).toContain("UTC");
});

it.each([
	["reset", "重置卡已使用", "success"], ["nothing_to_reset", "未消耗重置卡", "warning"],
	["no_credit", "这张重置卡已不可用", "warning"],
] as const)("展示明确兑换结果 %s", async (outcome, message, tone) => {
	await report(async () => ({ outcome, usage: usageReport }));
	await useCredit();
	expect(feedback()?.textContent).toContain(message);
	expect(feedback()?.getAttribute("data-tone")).toBe(tone);
});

it("兑换明确但刷新失败时保留结果和卡片，重试不沿用旧请求 ID", async () => {
	const consume = vi.fn<Props["onUse"]>().mockResolvedValue({ outcome: "nothing_to_reset" });
	await report(consume);
	await useCredit();
	expect(feedback()?.textContent).toMatch(/未消耗重置卡.*用量刷新失败/);
	expect(feedback()?.getAttribute("data-tone")).toBe("warning");
	expect(document.querySelectorAll(".reset-credit-use")).toHaveLength(3);
	await useCredit();
	expect(consume).toHaveBeenCalledTimes(2);
	expect(consume.mock.calls[1]?.[1]).not.toBe(consume.mock.calls[0]?.[1]);
});

it.each(["取消", "失败"] as const)("查询%s后恢复，结果不明的兑换仍沿用原请求 ID", async (failure) => {
	const consume = vi.fn<Props["onUse"]>().mockRejectedValue(new Error("未能确认重置结果"));
	const refresh = vi.fn<Refresh>().mockResolvedValue(usageReport).mockResolvedValueOnce(failure === "取消" ? "aborted" : {
		...usageReport, providers: usageReport.providers.map((provider) => provider.id === "openai-codex"
			? { id: provider.id, name: provider.name, kind: "error", error: { code: "timeout" } } : provider),
	});
	await report(consume, refresh);
	await useCredit();
	expect(feedback()?.querySelector('[role="alert"]')?.textContent).toBe("未能确认重置结果");
	await click(refreshButton());
	expect(credit()).toBeNull();
	await click(refreshButton());
	consume.mockResolvedValueOnce({ outcome: "already_redeemed", usage: usageReport });
	await useCredit();
	expect(consume).toHaveBeenCalledTimes(2);
	expect(consume.mock.calls[1]).toEqual(consume.mock.calls[0]);
	expect(feedback()?.textContent).toContain("无需重复消耗重置卡");
	expect(feedback()?.getAttribute("data-tone")).toBe("success");
});

it("刷新期间禁用兑换和重复刷新，失败后显示错误并恢复操作", async () => {
	const result = Promise.withResolvers<Props["value"]>();
	await report(vi.fn(), () => result.promise);
	await click(refreshButton());
	expect(credit()?.disabled).toBe(true);
	expect(refreshButton()?.disabled).toBe(true);
	await act(async () => result.reject(new Error("连接已断开")));
	expect(feedback()?.querySelector('[role="alert"]')?.textContent).toBe("连接已断开");
	expect(credit()?.disabled).toBe(false);
	expect(refreshButton()?.disabled).toBe(false);
});

it("兑换期间禁止刷新，认证失败显示原始错误，刷新成功后清除提示", async () => {
	const result = Promise.withResolvers<UsageResetResult>();
	await report(() => result.promise);
	await useCredit();
	expect(refreshButton()?.disabled).toBe(true);
	await act(async () => { result.reject(new Error("Codex 认证失败，请重新登录。")); });
	expect(feedback()?.querySelector('[role="alert"]')?.textContent).toBe("Codex 认证失败，请重新登录。");
	expect(credit()?.disabled).toBe(false);
	await click(refreshButton());
	expect(feedback()).toBeNull();
});
