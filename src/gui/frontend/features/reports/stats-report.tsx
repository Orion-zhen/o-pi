import type { ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { IconButton } from "@/ui/icon-button.tsx";
import { useClipboard } from "@/ui/use-clipboard.ts";
import { CacheWarming } from "./cache-warming.tsx";
import type { ContextBreakdownItem, StatsSnapshot } from "../../../../harness/observability/stats/types.ts";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { Bar, duration, Empty, Facts, Metrics, money, number, percent, ReportStamp, Section } from "./shared.tsx";

const contextLabels: Record<ContextBreakdownItem["id"], string> = {
	system: "系统提示词", tool_definitions: "工具定义", project_context: "项目上下文", subagents: "子代理",
	skills: "技能", conversation_history: "对话历史", tool_calls: "工具调用", tool_outputs: "工具输出",
	current_user: "当前用户输入", unknown_delta: "未归类开销",
};

function CopyValue({ value, label }: { value: string; label: string }) {
	const clipboard = useClipboard();
	return <span className="flex items-center gap-1"><code className="min-w-0 select-text">{value}</code>
		<IconButton size="icon-xs" label={clipboard.status === "copied" ? "已复制" : clipboard.status === "error" ? "复制失败，重试" : "复制" + label}
			onClick={() => void clipboard.copy(value)}>{clipboard.status === "copied" ? <Check /> : <Copy />}</IconButton>
	</span>;
}

export function StatsReport({ value }: { value: StatsSnapshot }) {
	const { session, usage, byModel, cache, context, tools } = value;
	const splits: [string, string][] = [];
	if (usage.reasoningTokens !== undefined) splits.push(["输出中的推理 Token", number(usage.reasoningTokens)]);
	if (usage.imageOutputTokens !== undefined) splits.push(["输出中的图像 Token", number(usage.imageOutputTokens)]);
	if (usage.cacheWrite1hTokens !== undefined) splits.push(["1 小时缓存写入 Token", number(usage.cacheWrite1hTokens)]);
	const details: [string, ReactNode][] = [
		["会话 ID", <CopyValue label="会话 ID" value={session.sessionId} />],
		["会话文件", session.sessionFile ? <CopyValue label="文件路径" value={session.sessionFile} /> : "尚未落盘"],
		["工作目录", <code>{session.cwd}</code>], ["消息总数", number(session.totalMessages)],
	];
	if (session.modelReasoning !== undefined) details.push(["推理模型", session.modelReasoning ? "是" : "否"]);
	const ranked = [...tools.byName].sort((a, b) => b.calls - a.calls);
	const maxCalls = Math.max(0, ...ranked.map((tool) => tool.calls));
	return <div className="report-dashboard">
		<div className="report-intro"><span className="report-badge">{session.status === "running" ? "运行中" : "会话快照"}</span><h2>{session.modelId ?? "尚未选择模型"}</h2><p>{session.modelProvider}{session.thinkingLevel && ` · 思考级别 ${session.thinkingLevel}`}</p></div>
		<Metrics items={[
			{ label: "累计 Token", value: <AnimatedNumber value={usage.totalObservedTokens} /> },
			{ label: usage.costFromProvider ? "费用" : "估算费用", value: money(usage.costUsd) },
			{ label: "用户轮次", value: <AnimatedNumber value={session.userTurns} /> },
			{ label: "助手轮次", value: <AnimatedNumber value={session.assistantTurns} /> },
		]} />
		<p className="report-note">累计用量与费用覆盖整个会话树，包含工具、摘要和保温请求。上下文窗口只反映当前分支。</p>
		<Section title="上下文窗口">
			<Bar label="上下文占用" value={context.percent} tone={context.percent !== undefined && context.percent >= 80 ? "warning" : "accent"} />
			<Facts items={[["当前 Token", number(context.totalTokens)], ["窗口容量", number(context.contextWindow)], ["剩余 Token", number(context.remainingTokens)], ["计量方式", { estimated: "估算", mixed: "精确总量 + 估算拆分" }[context.confidence]]]} />
			{context.items.length ? <div className="report-bars">{context.items.map((item) => <Bar key={item.id} label={contextLabels[item.id]} value={item.share} text={`约 ${number(item.tokens)} Token · ${percent(item.share)}`} />)}</div> : <Empty>暂无上下文来源数据。</Empty>}
		</Section>
		<Section title="Token 与缓存">
			<div className="report-bars">{([
				["输入", usage.inputTokens], ["输出", usage.outputTokens], ["缓存读取", usage.cacheReadTokens], ["缓存写入", usage.cacheWriteTokens],
			] as const).map(([label, tokens]) => <Bar key={label} label={label} value={usage.totalObservedTokens > 0 ? tokens / usage.totalObservedTokens * 100 : undefined} text={`${number(tokens)} Token`} />)}</div>
			{splits.length > 0 && <Facts items={splits} />}
			<Bar label="对话累计缓存命中率" value={cache.totalHitRate} tone="success" />
			<Facts items={[["最近缓存命中率", percent(cache.latestHitRate)], ["缓存读写比", number(cache.readWriteRatio)], ["最近一轮 Token", number(usage.lastTurnTokens)], ["每助手轮平均 Token", number(usage.averageTokensPerAssistantTurn)], [usage.lastCostFromProvider ? "最近一轮费用" : "最近一轮估算费用", money(usage.lastCostUsd)]]} />
			<p className="report-note">缓存命中率只统计对话请求。</p>
		</Section>
		{byModel.length > 0 && <Section title="按响应模型统计">
			<div className="report-bars">{byModel.map(row => {
				const label = row.kind === "model" ? `${row.provider}/${row.model}` : row.kind === "tool" ? "工具调用" : "压缩与分支摘要";
				return <Bar key={row.kind === "model" ? JSON.stringify([row.provider, row.model]) : row.kind}
					label={label} value={usage.totalObservedTokens ? row.totalObservedTokens / usage.totalObservedTokens * 100 : undefined}
					text={`${number(row.totalObservedTokens)} Token · ${row.costFromProvider ? "费用" : "估算费用"} ${money(row.costUsd)}`}
					hint={`输入 ${number(row.inputTokens)} · 输出 ${number(row.outputTokens)} · 缓存读取 ${number(row.cacheReadTokens)} · 缓存写入 ${number(row.cacheWriteTokens)}`} />;
			})}</div>
			<p className="report-note">包含后台请求。工具和摘要缺少模型信息时单列。</p>
		</Section>}
		<CacheWarming warming={value.warming} totals={usage.cacheWarming} />
		<Section title="工具调用排行">
			<Facts items={[["调用次数", number(tools.calls)], ["工具结果数", number(tools.results)], ["成功", number(tools.successes)], ["失败", number(tools.failures)], ["启用 / 可用工具", `${number(tools.activeCount)} / ${number(tools.totalCount)}`]]} />
			{ranked.length ? <div className="report-bars">{ranked.map((tool) => <Bar key={tool.name} label={tool.name} value={maxCalls > 0 ? tool.calls / maxCalls * 100 : undefined} text={`${number(tool.calls)} 次`} hint={[tool.failures === undefined ? undefined : `失败 ${number(tool.failures)}`, tool.durationMs === undefined ? undefined : `耗时 ${duration(tool.durationMs)}`, tool.outputChars === undefined ? undefined : `输出 ${number(tool.outputChars)} 字符`].filter(Boolean).join(" · ")} tone={tool.failures ? "warning" : "accent"} />)}</div> : <Empty>尚无工具调用。</Empty>}
		</Section>
		<Section title="会话详情" detail><Facts items={details} /></Section>
		<ReportStamp at={value.generatedAt} />
	</div>;
}
