import { visibleWidth } from "@earendil-works/pi-tui";
import type { StatsSnapshot } from "../../harness/observability/stats/types.ts";
import type { LiveTelemetryReport } from "../../harness/observability/telemetry/report/types.ts";
import { bold, line, type Theme } from "../ui/theme.ts";

function pair(width: number, label: string, value: string | number) {
	return label + " ".repeat(Math.max(2, width - visibleWidth(label) - visibleWidth(String(value)))) + value;
}

export function statsText({ session, usage, tools, context, cache }: StatsSnapshot, { accent, muted, teal }: Theme, width: number) {
	const number = (value: number | undefined) => value?.toLocaleString() ?? "—";
	const metric = (label: string, value: string | number) => pair(width, muted(label), value);
	return [
		accent(bold("当前会话")), metric("对话轮次", session.userTurns), metric("消息", session.totalMessages),
		"", accent(bold("Token 用量")), metric("输入", number(usage.inputTokens)), metric("输出", number(usage.outputTokens)),
		metric("缓存读取", number(usage.cacheReadTokens)), metric("缓存写入", number(usage.cacheWriteTokens)),
		metric("合计", bold(number(usage.totalObservedTokens))),
		...(usage.costUsd === undefined ? [] : [metric(usage.costFromProvider ? "费用" : "估算费用", `$${usage.costUsd.toFixed(4)}`)]),
		...(cache.latestHitRate === undefined ? [] : [metric("最近命中率", teal(`${cache.latestHitRate.toFixed(1)}%`))]),
		...(cache.totalHitRate === undefined ? [] : [metric("累计命中率", teal(`${cache.totalHitRate.toFixed(1)}%`))]),
		"", accent(bold("上下文")), number(context.totalTokens) + muted(` / ${number(context.contextWindow)}`), "",
		pair(width, accent(bold("工具调用")), tools.calls), ...tools.byName.map(tool => metric(line(tool.name), tool.calls)),
	].join("\n");
}

export function telemetryText({ enabled, pending_calls, report }: LiveTelemetryReport, { accent, muted, good, danger }: Theme, width: number) {
	return [
		accent(bold("本次运行")), enabled ? good("● 已开启遥测") : muted("○ 遥测已关闭"),
		pair(width, muted("执行中"), pending_calls), pair(width, muted("已完成"), report.inventory.calls), "",
		...report.tools.flatMap(tool => [
			accent(bold(line(tool.tool))),
			pair(width, `${tool.calls} 次`, (tool.error_rate.numerator ? danger : muted)(`${tool.error_rate.numerator} 次出错`)),
			...(tool.duration_ms.p50 === undefined ? [] : [pair(width, muted("中位耗时"), `${Math.round(tool.duration_ms.p50)} ms`)]), "",
		]),
	].join("\n");
}
