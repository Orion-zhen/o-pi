import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import type { StatsSnapshot, UsageGroup, UsageTotals } from "../../../../harness/observability/stats/types.ts";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { MetricPicker, Ranking, Stack } from "./charts.tsx";
import { Bar, Facts, Group, Metrics, money, number, percent, Section } from "./shared.tsx";

const costLabel = (fromProvider: boolean | undefined) => fromProvider ? "费用" : "估算费用";
const parts = (usage: UsageTotals) => [
	{ label: "缓存读取", value: usage.cacheReadTokens, color: "var(--chart-1)" },
	{ label: "输入", value: usage.inputTokens, color: "var(--chart-2)" },
	{ label: "输出", value: usage.outputTokens, color: "var(--chart-3)" },
	{ label: "缓存写入", value: usage.cacheWriteTokens, color: "var(--chart-4)" },
];

export function UsageAndCost({ usage, turns, cache }: Pick<StatsSnapshot, "usage" | "turns" | "cache">) {
	const splits: [string, string][] = [];
	if (usage.reasoningTokens !== undefined) splits.push(["输出中的推理 Token", number(usage.reasoningTokens)]);
	if (usage.imageOutputTokens !== undefined) splits.push(["输出中的图像 Token", number(usage.imageOutputTokens)]);
	if (usage.cacheWrite1hTokens !== undefined) splits.push(["1 小时缓存写入 Token", number(usage.cacheWrite1hTokens)]);
	const warming = usage.cacheWarming;
	return <Group title="用量与费用" caption="整个会话树">
		<Metrics items={[
			{ label: "累计 Token", value: <AnimatedNumber value={usage.totalObservedTokens} /> },
			{ label: costLabel(usage.costFromProvider), value: money(usage.costUsd) },
		]} />
		<Stack parts={parts(usage)} />
		<Section title="用量明细" summary={turns ? `最近一轮 ${number(turns.last.tokens)} Token` : "暂无数据"}>
			<Facts items={[["每助手轮平均 Token", number(turns?.average.tokens)], ...splits]} />
			<p className="report-note">累计用量与费用包含工具、摘要和保温请求。轮均值仅统计对话请求。</p>
		</Section>
		<Section title="费用明细" summary={turns?.last.costUsd === undefined ? "暂无数据" : `最近一轮${costLabel(turns.last.costFromProvider)} ${money(turns.last.costUsd)}`}>
			<Facts items={[[`每助手轮平均${costLabel(turns?.average.costFromProvider)}`, money(turns?.average.costUsd)]]} />
			{warming && <Facts items={[[`保温累计${costLabel(warming.costFromProvider)}`, money(warming.costUsd)]]} />}
		</Section>
		<Section title="对话缓存命中率" summary={percent(cache.totalHitRate)}>
			<Bar label="对话累计缓存命中率" value={cache.totalHitRate} />
			<Facts items={[["最近缓存命中率", percent(cache.latestHitRate)], ["缓存读写比", number(cache.readWriteRatio)]]} />
		</Section>
	</Group>;
}

function modelLabel(model: UsageGroup) {
	return model.kind === "model" ? `${model.provider}/${model.model}` : model.kind === "tool" ? "工具调用" : "压缩与分支摘要";
}

function modelCost(model: UsageGroup) {
	return model.costUsd === undefined ? "暂无数据" : `${costLabel(model.costFromProvider)} ${money(model.costUsd)}`;
}

export function ModelUsage({ models }: { models: UsageGroup[] }) {
	const [metric, setMetric] = useState<"tokens" | "cost">("tokens");
	const compare = models.length > 1;
	const rows = models.map(model => {
		const tokens = model.totalObservedTokens;
		const facts: [string, string][] = [["累计 Token", number(tokens)]];
		if (compare) facts.push([costLabel(model.costFromProvider), money(model.costUsd)]);
		const label = modelLabel(model);
		const details = <><Facts items={facts} /><Stack parts={parts(model)} /></>;
		if (!compare) return { label, details, value: undefined, text: modelCost(model) };
		if (metric === "cost") return { label, details, value: model.costUsd, text: modelCost(model), secondary: tokens };
		return { label, details, value: tokens, text: number(tokens), secondary: model.costUsd };
	});
	return <Group title="按响应模型统计" caption="含后台请求">
		<div className="report-comparison">
			<AnimatePresence initial={false}>{compare && <Reveal className="flow-root">
				<MetricPicker label="模型对比指标" options={[["tokens", "Token"], ["cost", "费用"]]} value={metric} onChange={setMetric} />
			</Reveal>}</AnimatePresence>
			<Ranking rows={rows} />
		</div>
	</Group>;
}
