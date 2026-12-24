import type { ReactNode } from "react";
import { Check, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence } from "motion/react";
import { Crossfade, Fade, Reveal } from "@/ui/motion/animated.tsx";
import { feedback, settle } from "@/ui/motion/transitions.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { ContextRing } from "@/ui/icons/context-ring.tsx";
import { useClipboard } from "@/ui/platform/use-clipboard.ts";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import type { ContextBreakdownItem, ContextStats, StatsSnapshot, ToolStats } from "../../../../harness/observability/stats/types.ts";
import { CacheWarming } from "./cache-warming.tsx";
import { Ranking } from "./charts.tsx";
import { ModelUsage, UsageAndCost } from "./stats-usage.tsx";
import { Bar, changingText, Facts, Group, number, percent, ReportData, ReportStamp, Section, useReportTime } from "./shared.tsx";

const contextLabels: Record<ContextBreakdownItem["id"], string> = {
	system: "系统提示词", tool_definitions: "工具定义", project_context: "项目上下文", subagents: "子代理",
	skills: "技能", conversation_history: "对话历史", tool_calls: "工具调用", tool_outputs: "工具输出",
	current_user: "当前用户输入", unknown_delta: "未归类开销",
};

function ContextWindow({ context }: { context: ContextStats }) {
	const items = context.items.toSorted((a, b) => b.tokens - a.tokens);
	const largest = items[0];
	const used = context.percent;
	return <Group title="上下文窗口" caption="当前分支">
		<div className="report-context">
			<AnimatePresence initial={false}>{used !== undefined && <Fade className="report-ring" data-tone={used >= 80 ? "warning" : "accent"} role="meter"
				initial={{ width: 0, opacity: 0 }} animate={{ width: "7em", opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={settle}
				aria-label="上下文占用" aria-valuenow={Math.min(100, used)} aria-valuetext={percent(used)}>
				<ContextRing className="size-full" percent={used} />
				<strong><AnimatedNumber value={used} format={percent} transition={feedback} /></strong>
			</Fade>}</AnimatePresence>
			<div className="report-capacity">
				<strong>{context.totalTokens === undefined ? "暂无数据" : <>
					{context.confidence === "estimated" && "约 "}<AnimatedNumber value={context.totalTokens} /><small> Token</small>
				</>}</strong>
				{context.contextWindow !== undefined && <small>总容量 <AnimatedNumber value={context.contextWindow} /> Token</small>}
			</div>
		</div>
		<Section title="来源估算" summary={largest?.share === undefined ? "暂无数据" : `${contextLabels[largest.id]}占 ${percent(largest.share)}`}>
			{context.remainingTokens !== undefined && <Facts items={[["剩余 Token", number(context.remainingTokens)]]} />}
			<ReportData empty={!items.length && "暂无上下文来源数据。"}>
				<AnimatePresence initial={false}>{items.map(item => <Reveal layout="position" key={item.id}>
					<Bar label={contextLabels[item.id]} value={item.share} text={`约 ${number(item.tokens)} Token · ${percent(item.share)}`} />
				</Reveal>)}</AnimatePresence>
			</ReportData>
			<p className="report-note">{context.confidence === "estimated" ? "总量与来源均为估算。" : "总量精确，来源为估算。"}</p>
		</Section>
	</Group>;
}

function ToolUsage({ tools }: { tools: ToolStats }) {
	return <Section title="工具调用排行" summary={<Crossfade value={`${tools.calls}/${tools.failures}`}>
		{number(tools.calls)} 次{tools.failures ? <span data-tone="danger"> · {number(tools.failures)} 次失败</span> : null}
	</Crossfade>}>
		<ReportData empty={!tools.byName.length && "尚无工具调用。"}>
			<Ranking inline rows={tools.byName.map(tool => {
				const details: [string, string][] = [["调用次数", number(tool.calls)]];
				if (tool.failures !== undefined) details.push(["失败", number(tool.failures)]);
				if (tool.outputChars !== undefined) details.push(["输出字符", number(tool.outputChars)]);
				return { label: tool.name, value: tool.calls, text: `${number(tool.calls)} 次`, details: <Facts items={details} /> };
			})} />
		</ReportData>
		<Facts items={[["工具结果数", number(tools.results)], ["成功", number(tools.successes)], ["失败", number(tools.failures)], ["启用 / 可用工具", `${number(tools.activeCount)} / ${number(tools.totalCount)}`]]} />
	</Section>;
}

function CopyValue({ value, label }: { value: string; label: string }) {
	const clipboard = useClipboard();
	const copyLabel = { copied: "已复制", error: "复制失败，重试", idle: `复制${label}` }[clipboard.status];
	return <span className="flex items-center gap-1"><code className="min-w-0 select-text">{value}</code>
		<IconButton size="icon-xs" label={copyLabel}
			onClick={() => void clipboard.copy(value)}><MorphIcon icon={clipboard.status === "copied" ? Check : Copy} spring="smooth" size="1em" /></IconButton>
	</span>;
}

export function StatsReport({ value }: { value: StatsSnapshot }) {
	const { session, usage, byModel, cache, context, tools } = value;
	const time = useReportTime();
	const details: [string, ReactNode][] = [
		["会话 ID", <CopyValue label="会话 ID" value={session.sessionId} />],
		["会话文件", session.sessionFile ? <CopyValue label="文件路径" value={session.sessionFile} /> : "尚未落盘"],
		["工作目录", <code>{session.cwd}</code>], ["消息总数", number(session.totalMessages)],
	];
	if (session.modelReasoning !== undefined) details.push(["推理模型", session.modelReasoning ? "是" : "否"]);
	const model = session.modelId ? `${session.modelProvider}/${session.modelId}:${session.thinkingLevel}` : "尚未选择模型";
	const status = session.status === "running" ? "运行中" : "会话快照";
	return <div className="report-dashboard inspector-report">
		<header className="report-intro">
			<h2>{changingText(model)}</h2>
			<span className="report-badge">{changingText(status)}</span>
			<p>用户 <AnimatedNumber value={session.userTurns} /> 轮 · 助手 <AnimatedNumber value={session.assistantTurns} /> 轮</p>
		</header>
		<ContextWindow context={context} />
		<UsageAndCost usage={usage} turns={value.turns} cache={cache} />
		<AnimatePresence initial={false}>{byModel.length > 0 && <Reveal className="report-models"><ModelUsage models={byModel} /></Reveal>}</AnimatePresence>
		<Group>
			<CacheWarming warming={value.warming} totals={usage.cacheWarming} />
			<ToolUsage tools={tools} />
			<Section title="会话详情" summary={`${number(session.totalMessages)} 条消息`}><Facts items={details} /></Section>
		</Group>
		<ReportStamp at={value.generatedAt} time={time} />
	</div>;
}
