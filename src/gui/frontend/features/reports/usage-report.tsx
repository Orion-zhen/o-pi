import { useRef } from "react";
import { useOperation } from "@/connection/use-operation.ts";
import { RefreshCw } from "lucide-react";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Crossfade } from "@/ui/motion/animated.tsx";
import type { UsageResetResult } from "../../../../protocol/actions.ts";
import type { BalanceUsage, PlanUsage, ProviderUsage, UsageResetOutcome, UsageSnapshot } from "../../../../harness/models/usage/types.ts";
import { usageErrorText, usageMeter } from "../../../../client/usage.ts";
import { Bar, Empty, Facts, Metrics, percent, ReportStamp, useReportTime, type ReportTime } from "./shared.tsx";
import { ResetCredits, type ResetCreditAction } from "./reset-credits.tsx";

const resetMessages: Record<UsageResetOutcome, string> = {
	reset: "重置卡已使用，Codex 额度已重置。",
	already_redeemed: "这次请求已处理，无需重复消耗重置卡。",
	nothing_to_reset: "当前没有需要重置的额度，未消耗重置卡。",
	no_credit: "这张重置卡已不可用，请查看最新卡片列表。",
};

export function UsageReport({ value, onRefresh, onUse, disabled }: {
	value: UsageSnapshot | "aborted";
	onRefresh: () => Promise<void>;
	onUse: (creditId: string, requestId: string) => Promise<UsageResetResult>;
	disabled: boolean;
}) {
	// 请求 ID 与面板同寿命，只有兑换结果明确后才更换。
	const requests = useRef(new Map<string, string>());
	const time = useReportTime(value === "aborted" ? undefined : value.timeZone);
	const { state, run, pending, error } = useOperation(async (creditId?: string) => {
		if (creditId === undefined) { await onRefresh(); return; }
		const requestId = requests.current.get(creditId) ?? crypto.randomUUID();
		requests.current.set(creditId, requestId);
		const { outcome, usage } = await onUse(creditId, requestId);
		requests.current.delete(creditId);
		return {
			text: resetMessages[outcome] + (usage ? "" : " 用量刷新失败，请刷新后查看最新额度。"),
			tone: usage && (outcome === "reset" || outcome === "already_redeemed") ? "success" : "warning",
		} as const;
	});
	const message = state.state === "succeeded" ? state.value : undefined;
	const pendingId = state.state === "pending" ? state.args[0] : undefined;
	const refreshing = pending && pendingId === undefined;
	const resetAction = { use: run, pendingId, disabled: disabled || pending };
	return <div className="report-dashboard">
		{value === "aborted" ? <Empty>用量情况查询已取消。</Empty> : <>
			{value.providers.length === 0 && <Empty>暂无已配置的套餐或 API 余额服务。</Empty>}
			{value.providers.map((provider) => <ProviderCard key={provider.id} provider={provider} time={time} generatedAt={value.generatedAt} resetAction={resetAction} />)}
		</>}
		<Feedback compact message={message?.text ?? error} tone={state.state === "failed" ? "error" : message?.tone} />
		<div className="usage-report-footer">
			{value !== "aborted" && <ReportStamp at={value.generatedAt} time={time} />}
			<Button variant="outline" size="sm" disabled={resetAction.disabled} aria-busy={refreshing} onClick={() => run()}>
				<RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
				<Crossfade animateWidth value={refreshing ? "刷新中…" : "刷新"} />
			</Button>
		</div>
	</div>;
}

function ProviderCard({ provider, time, generatedAt, resetAction }: { provider: ProviderUsage; time: ReportTime; generatedAt: string; resetAction: ResetCreditAction }) {
	const subtitle = provider.kind === "plan" ? provider.plan : provider.kind === "balance" ? "API 余额" : undefined;
	return <section className="report-section" aria-label={provider.name}>
		<header className="usage-provider-header">
			<h3>{provider.name}</h3>
			{subtitle && <span className="usage-provider-subtitle">{subtitle}</span>}
		</header>
		<div className="report-section-body">
			{provider.kind === "error" ? <Feedback compact message={usageErrorText(provider.error)} tone="error" />
				: provider.kind === "balance" ? <ApiBalance value={provider} /> : <>
					<PlanDetails value={provider} time={time} />
					{provider.resetCredits !== undefined && <ResetCredits value={provider.resetCredits} time={time} generatedAt={generatedAt} action={resetAction} />}
				</>}
		</div>
	</section>;
}

function PlanDetails({ value, time }: { value: PlanUsage; time: ReportTime }) {
	return <>
		{value.windows.length === 0 ? <Empty>服务商暂未提供额度窗口。</Empty> : <div className="report-bars">{value.windows.map((window, index) => {
			const { remaining, tone } = usageMeter(window.usedPercent);
			return <div className="report-usage-window" key={index}>
				<Bar label={[window.sectionLabel, window.label].filter(Boolean).join(" · ")} value={remaining} text={remaining === undefined ? "用量暂不可用" : `剩余 ${percent(remaining)}`} tone={tone} />
				<dl className="usage-reset">
					<dt>重置时间</dt>
					<dd>{window.resetsAt === undefined ? "未提供" : <time dateTime={window.resetsAt}>{time.format(window.resetsAt)}</time>}</dd>
				</dl>
			</div>;
		})}</div>}
		{value.details.length > 0 && <Facts items={value.details.map((detail) => [detail.label, detail.value])} />}
	</>;
}

function ApiBalance({ value }: { value: BalanceUsage }) {
	return <>
		{value.balances.length === 0 ? <Empty>服务商未提供余额明细。</Empty> : value.balances.map((balance, index) => <div className="usage-balance" key={index}>
			<Metrics items={[{ label: "可用余额", value: `${balance.currency} ${balance.total}` }]} />
			<div className="usage-balance-details">
				<Facts items={[["充值余额", `${balance.currency} ${balance.toppedUp}`]]} />
				<Facts items={[["赠金余额", `${balance.currency} ${balance.granted}`]]} />
			</div>
		</div>)}
		<Feedback message={!value.isAvailable ? "余额不足，暂不可调用 API" : ""} tone="warning" />
	</>;
}
