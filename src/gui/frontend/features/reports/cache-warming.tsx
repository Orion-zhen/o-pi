import type { ReactNode } from "react";
import type { StatsSnapshot } from "../../../../harness/observability/stats/types.ts";
import { Crossfade } from "@/ui/motion/animated.tsx";
import { useSecondsUntil } from "@/ui/use-seconds-until.ts";
import { Facts, money, number, Section } from "./shared.tsx";

const reasons: Record<string, string> = {
	"waiting for first request": "等待首次请求",
	"cache warming disabled": "已关闭保温",
	"conversation context changed": "会话上下文已变化",
	"cache economics unavailable": "缺少提示词用量或缓存价格",
	"request cannot be replayed safely": "当前请求无法安全重放",
	"request disabled prompt caching": "当前请求已禁用提示词缓存",
	"cache lifetime unavailable": "缓存有效期未知或过短",
	"agent run settled": "本轮对话已结束",
	"30-minute idle safety limit reached": "已达到 30 分钟空闲保温时限",
	"one-hour safety limit reached": "已达到 1 小时保温时限",
	"cache refresh deadline missed": "错过缓存刷新时间",
	"expected savings below threshold": "预计净节省低于阈值",
	"cache warming output limit unavailable": "无法设置保温输出上限",
	"cache warming output limit disabled by dropParams": "dropParams 已移除保温输出上限",
};

function WarmStatus({ at, status }: { at: number | undefined; status: string }) {
	const seconds = useSecondsUntil(at ?? null);
	const text = seconds === null ? status : seconds > 60 ? `约 ${Math.ceil(seconds / 60)} 分钟后刷新` : seconds > 0 ? `${seconds} 秒后刷新` : "即将刷新";
	return <Crossfade value={text}>{at === undefined ? text : <time dateTime={new Date(at).toISOString()}>{text}</time>}</Crossfade>;
}

export function CacheWarming({ warming, totals }: { warming: StatsSnapshot["warming"]; totals: StatsSnapshot["usage"]["cacheWarming"] }) {
	const { mode, state, reason, nextWarmAt, decision } = warming;
	const status = { inactive: "未运行", scheduled: "已计划", refreshing: "刷新中" }[state];
	const rows: [string, ReactNode][] = [
		["保温策略", { off: "关闭", streaming: "仅运行中", idle: "运行中和空闲时" }[mode]],
		["当前状态", <Crossfade value={status}>{status}</Crossfade>],
	];
	if (reason) rows.push(["原因", reasons[reason] ?? reason]);
	if (nextWarmAt !== undefined) rows.push(["下次刷新", new Date(nextWarmAt).toLocaleTimeString("zh-CN")]);
	if (decision?.economicsAvailable) {
		rows.push(["单次预计成本", money(decision.warmCost)], ["预计净节省", money(decision.expectedSavings)]);
		if (state === "scheduled" && decision.action === "stop") rows.push(["成本判断", "预计净节省低于阈值，到时重新评估"]);
	}
	if (totals) rows.push(["累计刷新", number(totals.requests)], ["累计 Token", number(totals.tokens)],
		[totals.costFromProvider ? "累计费用" : "累计估算费用", money(totals.costUsd)]);
	return <Section title="缓存保温" summary={<WarmStatus at={nextWarmAt} status={status} />}><Facts items={rows} /></Section>;
}
