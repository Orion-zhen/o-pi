import type { AdoptionWindowStatistics, CandidateRankingReport, EditReport, GrepReport, LiveTelemetryReport, SearchEffectivenessReport, TelemetryReport } from "../../../../harness/observability/telemetry/report/types.ts";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { Bar, changingText, Facts, Group, Metrics, number, percent, ReportData, ReportStamp, Section, useReportTime } from "./shared.tsx";
import { Stack } from "./charts.tsx";
import { Distribution, ratePercent, rateText, ToolComparison } from "./tool-comparison.tsx";

function Adoption({ label, value }: { label: string; value: AdoptionWindowStatistics }) {
	if (!value.lists) return <Bar label={label} value={undefined} text="暂无样本" />;
	const rate = value.adoption_rate * 100;
	return <Bar label={label} value={rate} text={`${percent(rate)} · ${number(value.adopted_lists)} / ${number(value.lists)}`} />;
}

function GrepDetails({ grep }: { grep: GrepReport }) {
	const rates = [
		["直接命中", grep.direct_match], ["关联回退", grep.related_fallback],
		["空结果", grep.empty_result], ["关联恢复", grep.related_recovery],
	] as const;
	return <>
		<Facts items={[
			["调用", number(grep.calls)], ["成功 / 失败", `${number(grep.successful_calls)} / ${number(grep.failed_calls)}`],
			["排名采样", `${number(grep.ranking.observed_calls)} / ${number(grep.successful_calls)}`],
		]} />
		{rates.map(([label, rate]) => <Bar key={label} label={label} value={ratePercent(rate)} text={rateText(rate)} />)}
		<Section title="工作量">
			<Distribution label="搜索文件" value={grep.work.searched_files} />
			<Distribution label="解析文件" value={grep.work.parsed_files} />
			<Distribution label="返回区域" value={grep.work.returned_regions} />
			<Distribution label="估算 Token" value={grep.work.approx_tokens} />
		</Section>
		<Section title="限制与丢弃"><Facts items={[
			["结果上限触发", rateText(grep.limits.result)], ["深度上限触发", rateText(grep.limits.depth)],
			["条目上限触发", rateText(grep.limits.entries)], ["字节上限触发", rateText(grep.limits.bytes)],
			["丢弃文本命中", number(grep.capacity.dropped_text_hits.total)], ["丢弃关联结果", number(grep.capacity.dropped_related_results.total)],
			["超大文件跳过", number(grep.capacity.ast_skipped_oversized_files.total)],
		]} /></Section>
		{Object.entries(grep.ranking.by_algorithm).map(([algorithm, stats]) => <Section key={algorithm} title={`${algorithm} 排名分析`}>
			<Facts items={[
				["调用", number(stats.calls)], ["平均候选池", number(stats.candidate_pool.mean)], ["平均入选候选", number(stats.selected_candidates.mean)],
				["平均替换数", number(stats.mmr_replacements.mean)], ["平均文件多样性增益", number(stats.file_diversity_gain.mean)],
			]} />
			<Adoption label="即时采用" value={stats.immediate} /><Adoption label="有效采用" value={stats.productive} />
		</Section>)}
		{grep.findings.map(finding => <p className="report-message" data-tone={finding.severity === "warning" ? "warning" : "accent"} key={finding.code}>
			{finding.summary}<small>{rateText(finding.evidence)}</small>
		</p>)}
	</>;
}

function SearchDetails({ search }: { search: SearchEffectivenessReport }) {
	return <>
		<div className="report-block">
			<Bar label="候选转化率" value={search.candidates > 0 ? search.candidate_conversion_rate * 100 : undefined}
				hint={`${number(search.candidates)} 个候选中有 ${number(search.converted_candidates)} 个被后续操作使用`} />
		</div>
		<Section title="搜索明细" summary={`扫描 ${number(search.scanned_files)} 个文件`}>
			<Facts items={[
				["有候选的调用", number(search.calls_with_candidates)], ["零候选调用", number(search.zero_candidate_calls)],
				["后续检查", number(search.downstream_inspections)], ["后续修改", number(search.downstream_mutations)],
			]} />
			{Object.entries(search.by_tool).map(([tool, stats]) => <Bar key={tool} label={tool}
				value={stats.candidates > 0 ? stats.candidate_conversion_rate * 100 : undefined}
				hint={`${number(stats.calls)} 次调用 · ${number(stats.converted_candidates)} / ${number(stats.candidates)} 个候选被采用`} />)}
		</Section>
	</>;
}

function CandidateDetails({ candidates }: { candidates: CandidateRankingReport }) {
	const { immediate, pre_refinement, productive } = candidates.file_level;
	const sources = Object.entries(candidates.by_source).sort(([, a], [, b]) => b.participation_productive_rate - a.participation_productive_rate);
	return <>
		<Facts items={[["候选生成调用", number(candidates.producer_calls)], ["候选数", number(candidates.candidates)]]} />
		<Adoption label="即时采用" value={immediate} /><Adoption label="细化前采用" value={pre_refinement} /><Adoption label="有效采用" value={productive} />
		<Facts items={[
			["即时 MRR", number(immediate.mrr.value)],
			["每千字符有效采用列表", number(candidates.output_efficiency.productive_adopted_lists_per_1000_chars)],
			["无后续操作输出占比", percent(candidates.output_efficiency.no_action_output_share * 100)],
		]} />
		{sources.map(([source, stats]) => <Bar key={source} label={source} value={stats.participation_productive_rate * 100}
			hint={`参与 ${number(stats.participation_exposures)} · 独占 ${number(stats.exclusive_exposures)} · 有效贡献 ${number(stats.exclusive_productive)}–${number(stats.participation_productive)}`} />)}
		<p className="report-note">多个来源的贡献可能重叠，不能直接相加。</p>
	</>;
}

function SearchResults({ report }: { report: TelemetryReport }) {
	const { search_effectiveness: search, candidate_ranking: candidates, grep } = report;
	const grepSummary = grep.direct_match.samples ? `直接命中 ${number(grep.direct_match.numerator)} 次` : `${number(grep.calls)} 次调用`;
	const adoption = candidates.producer_calls ? `有效采用 ${percent(candidates.file_level.productive.adoption_rate * 100)}` : "暂无样本";
	return <Group title="搜索效果" caption={`${number(search.calls)} 次搜索`}>
		<ReportData empty={search.calls === 0 && "尚无搜索调用。"}><SearchDetails search={search} /></ReportData>
		<Section title="Grep 管线" summary={grepSummary}>
			<ReportData empty={grep.calls === 0 && "尚无 grep 调用。"}><GrepDetails grep={grep} /></ReportData>
		</Section>
		<Section title="候选采用与来源" summary={adoption}>
			<ReportData empty={candidates.producer_calls === 0 && "尚无候选采用样本。"}><CandidateDetails candidates={candidates} /></ReportData>
		</Section>
		<AnimatePresence initial={false}>{(search.calls > 0 || candidates.producer_calls > 0) && <Reveal className="report-footnote">
			<p className="report-note">转化和采用根据后续操作推断，不代表精确评分。</p>
		</Reveal>}</AnimatePresence>
	</Group>;
}

function EditDetails({ edit }: { edit: EditReport }) {
	const { batches } = edit;
	return <>
		<Stack parts={[
			{ label: "成功", value: edit.successful_calls, color: "var(--success)" },
			{ label: "失败", value: edit.failed_calls, color: "var(--destructive)" },
		]} />
		<Facts items={[
			["无变更", number(edit.no_change_calls)], ["批次数", number(batches.batches)], ["多文件批次", number(batches.multi_file_batches)],
			["部分失败批次", number(batches.partial_failure_batches)], ["潜在可减少调用数", number(batches.potential_call_reduction)],
		]} />
		<Distribution label="每次编辑数" value={edit.edits_per_call} />
		<Distribution label="每批调用数" value={batches.calls_per_batch} />
		<Distribution label="每批文件数" value={batches.files_per_batch} />
	</>;
}

export function TelemetryReport({ value }: { value: LiveTelemetryReport }) {
	const { report } = value;
	const time = useReportTime();
	const { inventory, tools, edit, metadata } = report;
	const errors = tools.reduce((sum, tool) => sum + tool.error_rate.numerator, 0);
	const successRate = inventory.calls ? (inventory.calls - errors) / inventory.calls * 100 : undefined;
	const status = value.enabled ? "采集已启用" : "采集已停用";
	return <div className="report-dashboard inspector-report">
		<header className="report-intro"><h2>工具运行概览</h2><span className="report-badge" data-tone={value.enabled ? "success" : "warning"}>{changingText(status)}</span></header>
		<Group><Metrics items={[
			{ label: "已完成调用", value: <AnimatedNumber value={inventory.calls} /> },
			{ label: "成功率", value: percent(successRate) },
			{ label: "错误次数", value: <AnimatedNumber value={errors} />, tone: errors > 0 ? "danger" : "accent" },
			{ label: "进行中", value: <AnimatedNumber value={value.pending_calls} /> },
		]} /></Group>
		<ToolComparison tools={tools} calls={inventory.calls} />
		<SearchResults report={report} />
		<Group>
			<Section title="编辑与批处理" summary={`${number(edit.calls)} 次调用 · ${number(edit.failed_calls)} 次失败`}>
				<ReportData empty={edit.calls === 0 && "尚无编辑调用。"}><EditDetails edit={edit} /></ReportData>
			</Section>
			<Section title="采集详情" summary={`${number(metadata.parsed_records)} 条记录`}><Facts items={[
				["会话 ID", value.session_id], ["运行 ID", value.run_id], ["工具种类", number(inventory.tools)],
				["已解析记录", number(metadata.parsed_records)],
			]} /></Section>
		</Group>
		<ReportStamp at={metadata.generated_at} time={time} />
	</div>;
}
