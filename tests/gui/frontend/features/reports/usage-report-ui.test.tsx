import { act, type ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { UsageResetResult } from "../../../../../src/protocol/actions.ts";
import { UsageReport } from "../../../../../src/gui/frontend/features/reports/usage-report.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/tooltip.tsx";
import { click } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { usageReport } from "../../../../helpers/report-fixtures.ts";

const render = useReactFixture();
type Props = ComponentProps<typeof UsageReport>;
function report(onUse: Props["onUse"], value: Props["value"] = usageReport, onRefresh = async () => {}) {
	return render(<TooltipProvider><UsageReport value={value} onUse={onUse} onRefresh={onRefresh} disabled={false} /></TooltipProvider>);
}
beforeEach(() => {
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
	vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
const credit = () => document.querySelector<HTMLButtonElement>(".reset-credit-use");
const refreshButton = () => document.querySelector<HTMLButtonElement>(".usage-report-footer button");
async function checkLockedButtons() {
	for (const element of document.querySelectorAll("button")) {
		expect(element.disabled).toBe(true);
		await click(element);
	}
}
async function useCredit() {
	await click(credit());
	await click(credit());
}

it.each([
	["reset", "重置卡已使用"], ["nothing_to_reset", "未消耗重置卡"],
	["no_credit", "这张重置卡已不可用"], ["already_redeemed", "无需重复消耗重置卡"],
] as const)("展示明确兑换结果 %s", async (outcome, message) => {
	const consume = vi.fn<Props["onUse"]>().mockResolvedValue({ outcome, usage: usageReport });
	await report(consume);
	await useCredit();
	expect(document.body.textContent).toContain(message);
	expect(consume).toHaveBeenCalledOnce();
});

it("兑换明确但刷新失败时保留结果和卡片，重试不沿用旧请求 ID", async () => {
	const consume = vi.fn<Props["onUse"]>().mockResolvedValue({ outcome: "nothing_to_reset" });
	await report(consume);
	await useCredit();
	expect(document.body.textContent).toContain("当前没有需要重置的额度，未消耗重置卡。");
	expect(document.body.textContent).toContain("用量刷新失败，请刷新后查看最新额度。");
	expect(document.body.textContent).not.toContain("未能确认");
	expect(document.querySelectorAll(".reset-credit-use")).toHaveLength(3);
	await useCredit();
	expect(consume).toHaveBeenCalledTimes(2);
	expect(consume.mock.calls[1]?.[1]).not.toBe(consume.mock.calls[0]?.[1]);
});

it.each(["取消", "失败"] as const)("查询%s后恢复，结果不明的兑换仍沿用原请求 ID", async (failure) => {
	const consume = vi.fn<Props["onUse"]>().mockRejectedValue(new Error("未能确认重置结果"));
	await report(consume);
	await useCredit();
	expect(document.body.textContent).toContain("未能确认重置结果");
	expect(consume).toHaveBeenCalledOnce();
	await report(consume, failure === "取消" ? "aborted" : {
		...usageReport, providers: usageReport.providers.map((provider) => provider.id === "openai-codex"
			? { id: provider.id, name: provider.name, kind: "error", error: { code: "timeout" } } : provider),
	});
	expect(credit()).toBeNull();
	await report(consume);
	consume.mockResolvedValueOnce({ outcome: "already_redeemed", usage: usageReport });
	await useCredit();
	expect(consume).toHaveBeenCalledTimes(2);
	expect(consume.mock.calls[1]).toEqual(consume.mock.calls[0]);
	expect(document.body.textContent).toContain("无需重复消耗重置卡");
});

it("刷新期间禁用兑换和重复刷新，完成后恢复", async () => {
	const result = Promise.withResolvers<void>();
	const refresh = vi.fn(async () => result.promise);
	const consume = vi.fn<Props["onUse"]>().mockResolvedValue({ outcome: "reset", usage: usageReport });
	await report(consume, usageReport, refresh);
	await click(refreshButton());
	await checkLockedButtons();
	expect(refresh).toHaveBeenCalledOnce();
	expect(consume).not.toHaveBeenCalled();
	await act(async () => result.resolve());
	expect(credit()?.disabled).toBe(false);
	expect(refreshButton()?.disabled).toBe(false);
});

it("兑换和刷新共用执行状态，失败提示不覆盖为泛化错误", async () => {
	const result = Promise.withResolvers<UsageResetResult>();
	const consume = vi.fn(async () => result.promise);
	const refresh = vi.fn(async () => {});
	await report(consume, usageReport, refresh);
	await useCredit();
	await checkLockedButtons();
	expect(consume).toHaveBeenCalledOnce();
	expect(refresh).not.toHaveBeenCalled();
	await act(async () => { result.reject(new Error("Codex 认证失败，请重新登录。")); });
	expect(document.body.textContent).toContain("Codex 认证失败，请重新登录。");
	expect(document.body.textContent).not.toContain("未能确认");
	expect(credit()?.disabled).toBe(false);
	expect(refresh).not.toHaveBeenCalled();
	await click(refreshButton());
	expect(refresh).toHaveBeenCalledOnce();
	const visible = [...document.querySelectorAll('[role="status"]')].filter((element) => !element.closest('[aria-hidden="true"]'));
	expect(visible.map((element) => element.textContent).join("\n")).not.toContain("Codex 认证失败");
});
