import type { LiveTelemetryReport, NumericSummary, RateSummary } from "../../../../harness/observability/telemetry/report/types.ts";
import { useState } from "react";
import { MetricPicker, Ranking } from "./charts.tsx";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { changingText, duration, Facts, Group, number, percent, ReportData } from "./shared.tsx";

type ToolStatistics = LiveTelemetryReport["report"]["tools"][number];

export const ratePercent = (rate: RateSummary) => rate.value === undefined ? undefined : rate.value * 100;
export const rateText = (rate: RateSummary) => rate.samples ? `${percent(ratePercent(rate))} · ${number(rate.numerator)} / ${number(rate.samples)}` : "暂无样本";

export function Distribution({ label, value, format = number }: { label: string; value: NumericSummary; format?: typeof number }) {
	return <div className="report-distribution">
		<h4>{label}<small>{number(value.samples)} 个样本</small></h4>
		{value.samples > 0 && <Facts items={[["平均", format(value.mean)], ["P50", format(value.p50)], ["P95", format(value.p95)]]} />}
	</div>;
}

function ToolDetails({ tool }: { tool: ToolStatistics }) {
	return <>
		<Facts items={[
			["调用次数", number(tool.calls)], ["成功", rateText(tool.success_rate)], ["错误", rateText(tool.error_rate)],
			...Object.entries(tool.error_codes).map(([code, count]): [string, string] => [`错误 · ${code}`, number(count)]),
			["输出截断", rateText(tool.truncation_rate)],
		]} />
		<Distribution label="耗时" value={tool.duration_ms} format={duration} />
		<Distribution label="输出字符" value={tool.output_chars} />
		<Facts items={[
			["多范围调用", number(tool.multi_scope_calls)], ["范围错误", number(tool.scope_errors)],
			["参数修复", rateText(tool.repair.repaired_rate)], ["分发调用", number(tool.repair.fanout_calls)],
			...Object.entries(tool.repair.operations).map(([operation, count]): [string, string] => [`修复 · ${operation}`, number(count)]),
		]} />
	</>;
}

function ToolRanking({ tools }: { tools: ToolStatistics[] }) {
	const [metric, setMetric] = useState<"calls" | "duration" | "errors">("calls");
	const rows = tools.map(tool => {
		const label = tool.tool;
		const details = <ToolDetails tool={tool} />;
		if (metric === "duration") return { label, details, value: tool.duration_ms.p95, text: duration(tool.duration_ms.p95) };
		const value = metric === "calls" ? tool.calls : tool.error_rate.numerator;
		return { label, details, value, text: `${number(value)} 次` };
	});
	return <div className="report-comparison">
		<MetricPicker label="工具对比指标" value={metric} onChange={setMetric}
			options={[["calls", "调用次数"], ["duration", "P95 耗时"], ["errors", "错误次数"]]} />
		<Ranking inline rows={rows} danger={metric === "errors"} />
	</div>;
}

export function ToolComparison({ tools, calls }: { tools: ToolStatistics[]; calls: number }) {
	return <Group title="工具表现" caption={`已完成 ${number(calls)} 次调用`}>
		<ReportData empty={tools.length === 0 && "尚无已完成的工具调用。"}>
			<ToolRanking tools={tools} />
			<AnimatePresence initial={false}>{tools.filter(tool => tool.error_rate.numerator > 0).map(tool => <Reveal key={tool.tool}>
				<div className="report-error">
					<span>{tool.tool} 出错 {changingText(number(tool.error_rate.numerator))} 次</span>
					<span data-tone="danger">成功率 {changingText(percent(ratePercent(tool.success_rate)))}</span>
				</div>
			</Reveal>)}</AnimatePresence>
		</ReportData>
	</Group>;
}
