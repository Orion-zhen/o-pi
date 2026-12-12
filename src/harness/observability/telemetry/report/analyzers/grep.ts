import type { CallRecord } from "../../types.ts";
import { callKey, compare, countField, numericSummary, rateSummary, summarizeGroups } from "../shared.ts";
import type { GrepFinding, RateSummary } from "../types.ts";
import { adoptionWindow } from "./candidate-ranking.ts";
import {
	filterObservations,
	type CandidateObservation,
	type CandidateObservationSet,
} from "./candidate-observations.ts";

type ResultKind = "verified" | "related";

export function summarizeGrep(calls: readonly CallRecord[], observed: CandidateObservationSet) {
	const stats = grepStatistics(calls, observed);
	return { ...stats, findings: grepFindings(stats) };
}

function grepStatistics(calls: readonly CallRecord[], observed: CandidateObservationSet) {
	const grepCalls = calls.filter((call) => call.tool === "grep");
	const successful = grepCalls.filter((call) => call.status === "success");
	const pathObserved = successful.flatMap(pipelineObservation);
	const direct = pathObserved.filter((item) => item.textHits > 0);
	const withoutDirect = pathObserved.filter((item) => item.textHits === 0);
	const related = withoutDirect.filter((item) => item.relatedCandidates > 0);
	const empty = withoutDirect.filter((item) => item.returnedMatches === 0);
	const grepObserved = filterObservations(observed, call => call.tool === "grep");
	const capacity = {
		dropped_text_hits: pressure(successful, "dropped_text_hit_count"),
		dropped_related_anchors: pressure(successful, "dropped_related_anchor_count"),
		dropped_related_results: pressure(successful, "dropped_related_result_count"),
		ast_skipped_oversized_files: pressure(successful, "ast_skipped_oversized_file_count"),
	};
	const limits = {
		result: truncationRate(successful, "result_limit"),
		depth: truncationRate(successful, "depth_limit"),
		entries: truncationRate(successful, "entry_limit"),
		bytes: truncationRate(successful, "byte_limit"),
	};
	const byResultKind = {
		verified: channelStatistics(grepCalls, grepObserved, "verified"),
		related: channelStatistics(grepCalls, grepObserved, "related"),
	};
	const bySource = sourceStatistics(grepObserved.observations);
	const ranking = rankingStatistics(successful, grepObserved);
	return {
		heuristic: true as const,
		method: "text_hit_count separates direct matches from zero-hit related fallback; successful downstream read/edit/write calls use the shared unique-attribution windows",
		calls: grepCalls.length,
		successful_calls: successful.length,
		failed_calls: grepCalls.length - successful.length,
		execution_path_observed_calls: pathObserved.length,
		direct_match: rateSummary(direct.length, pathObserved.length),
		related_fallback: rateSummary(related.length, pathObserved.length),
		empty_result: rateSummary(empty.length, pathObserved.length),
		related_recovery: rateSummary(related.length, withoutDirect.length),
		work: {
			searched_files: countSummary(successful, "searched_file_count"),
			searched_bytes: countSummary(successful, "searched_byte_count"),
			text_hits: countSummary(successful, "text_hit_count"),
			parsed_files: countSummary(successful, "parsed_file_count"),
			ast_augmented_calls: observedPositiveRate(successful, "parsed_file_count"),
			returned_regions: countSummary(successful, "returned_match_count"),
			returned_files: countSummary(successful, "returned_file_count"),
			approx_tokens: countSummary(successful, "approx_token_count"),
		},
		limits,
		capacity,
		ranking,
		by_result_kind: byResultKind,
		by_source: bySource,
	};
}

function channelStatistics(
	calls: readonly CallRecord[],
	observed: CandidateObservationSet,
	kind: ResultKind,
) {
	const matches = calls.flatMap(call => {
		const count = call.candidates?.filter(candidate => candidate.group === kind).length;
		return count ? [{ key: callKey(call), count }] : [];
	});
	const callKeys = new Set(matches.map(item => item.key));
	const attributions = observed.attributions.filter((item) =>
		callKeys.has(callKey(item.producer)) && item.file.candidate.group === kind);
	const adoption = (key: "immediate" | "pre_refinement" | "productive") => {
		const adopted = new Set(attributions.filter(item => item[key]).map(item => callKey(item.producer)));
		return rateSummary(adopted.size, matches.length);
	};
	return {
		calls: matches.length,
		candidates: matches.reduce((sum, item) => sum + item.count, 0),
		immediate_adoption: adoption("immediate"),
		pre_refinement_adoption: adoption("pre_refinement"),
		productive_adoption: adoption("productive"),
		downstream_inspections: attributions.filter((item) => item.inspection).length,
		downstream_mutations: attributions.filter((item) => item.mutation).length,
	};
}

function adoptionRates(candidates: readonly CandidateObservation[]) {
	const rate = (key: "immediate" | "pre_refinement" | "productive") =>
		rateSummary(candidates.filter(item => item[key]).length, candidates.length);
	return {
		candidates: candidates.length,
		immediate_adoption: rate("immediate"),
		pre_refinement_adoption: rate("pre_refinement"),
		productive_adoption: rate("productive"),
	};
}

function sourceStatistics(observations: readonly CandidateObservation[]) {
	const sources = [...new Set(observations.flatMap((item) => item.candidate.sources))].sort(compare);
	return Object.fromEntries(sources.map((source) => {
		const participation = observations.filter((item) => item.candidate.sources.includes(source));
		return [source, adoptionRates(participation)] as const;
	}));
}

function rankingStatistics(
	calls: readonly CallRecord[],
	observed: CandidateObservationSet,
) {
	const groups = Map.groupBy(calls, rankingAlgorithm);
	const unobserved = groups.get(undefined)?.length ?? 0;
	return {
		observed_calls: calls.length - unobserved,
		unobserved_calls: unobserved,
		by_algorithm: summarizeGroups(groups, group => rankingAlgorithmStatistics(group, observed)),
	};
}

function rankingAlgorithmStatistics(
	calls: readonly CallRecord[],
	observed: CandidateObservationSet,
) {
	const callKeys = new Set(calls.map(callKey));
	const filtered = filterObservations(observed, call => callKeys.has(callKey(call)));
	const diversityGains = calls.flatMap((call) => {
		const selected = countField(call, "ranking_selected_file_count");
		const baseline = countField(call, "ranking_relevance_prefix_file_count");
		return selected === undefined || baseline === undefined ? [] : [selected - baseline];
	});
	const replacements = calls.flatMap((call) => countField(call, "ranking_mmr_replacement_count") ?? []);
	return {
		calls: calls.length,
		candidate_pool: countSummary(calls, "ranking_candidate_count"),
		eligible_candidates: countSummary(calls, "ranking_eligible_candidate_count"),
		selected_candidates: countSummary(calls, "ranking_selected_candidate_count"),
		relevance_head: countSummary(calls, "ranking_head_size"),
		tiers: countSummary(calls, "ranking_tier_count"),
		top_tier_candidates: countSummary(calls, "ranking_top_tier_candidate_count"),
		mmr_selected: countSummary(calls, "ranking_mmr_selected_count"),
		mmr_replacements: numericSummary(replacements),
		selection_changed: rateSummary(replacements.filter((value) => value > 0).length, replacements.length),
		relevance_prefix_files: countSummary(calls, "ranking_relevance_prefix_file_count"),
		selected_files: countSummary(calls, "ranking_selected_file_count"),
		file_diversity_gain: numericSummary(diversityGains),
		immediate: adoptionWindow(filtered, "file", "immediate"),
		pre_refinement: adoptionWindow(filtered, "file", "pre_refinement"),
		productive: adoptionWindow(filtered, "file", "productive"),
		by_tier: rankingBuckets(filtered.observations, (item) =>
			item.candidate.ranking_tier === undefined ? undefined : String(item.candidate.ranking_tier)),
		by_selection: rankingBuckets(filtered.observations, (item) => item.candidate.selection),
	};
}

function rankingBuckets(
	observations: readonly CandidateObservation[],
	keyOf: (item: CandidateObservation) => string | undefined,
) {
	return summarizeGroups(Map.groupBy(observations, keyOf), rankingBucket);
}

function rankingBucket(candidates: readonly CandidateObservation[]) {
	const productive = candidates.filter(item => item.productive);
	return {
		...adoptionRates(candidates),
		relevance_rank: numericSummary(candidates.flatMap((item) => item.candidate.relevance_rank ?? [])),
		rank_promotion: rankPromotionSummary(candidates),
		productive_rank_promotion: rankPromotionSummary(productive),
		primary_score: candidateScoreSummary(candidates, "ranking_score"),
		productive_primary_score: candidateScoreSummary(productive, "ranking_score"),
		auxiliary_score: candidateScoreSummary(candidates, "ranking_aux_score"),
		productive_auxiliary_score: candidateScoreSummary(productive, "ranking_aux_score"),
	};
}

function rankPromotionSummary(observations: readonly CandidateObservation[]) {
	return numericSummary(observations.flatMap((item) => {
		const relevanceRank = item.candidate.relevance_rank;
		return relevanceRank === undefined ? [] : [relevanceRank - item.candidate.rank];
	}));
}

function candidateScoreSummary(
	observations: readonly CandidateObservation[],
	key: "ranking_score" | "ranking_aux_score",
) {
	return numericSummary(observations.flatMap((item) => item.candidate[key] ?? []));
}

function rankingAlgorithm(call: CallRecord): string | undefined {
	const value = call.fields?.["ranking_algorithm"];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function grepFindings(report: ReturnType<typeof grepStatistics>): GrepFinding[] {
	if (report.calls === 0) {
		return [{
			code: "no_samples",
			severity: "info",
			summary: "没有 grep 调用，无法评价新版执行链。",
			evidence: rateSummary(0, 0),
		}];
	}
	const findings: GrepFinding[] = [];
	if (report.execution_path_observed_calls < report.successful_calls) {
		findings.push({
			code: "incomplete_pipeline_facts",
			severity: "warning",
			summary: `只有 ${report.execution_path_observed_calls}/${report.successful_calls} 次成功调用包含完整执行路径事实，相关指标不会纳入其余调用。`,
			evidence: rateSummary(report.execution_path_observed_calls, report.successful_calls),
		});
	}
	if (report.ranking.unobserved_calls > 0) {
		findings.push({
			code: "incomplete_ranking_facts",
			severity: "warning",
			summary: `只有 ${report.ranking.observed_calls}/${report.successful_calls} 次成功调用包含排序算法事实，算法对比不会纳入其余调用。`,
			evidence: rateSummary(report.ranking.observed_calls, report.successful_calls),
		});
	}
	if (report.related_recovery.samples > 0) {
		findings.push({
			code: "related_fallback_recovery",
			severity: report.related_recovery.numerator === 0 && report.related_recovery.samples >= 5 ? "warning" : "info",
			summary: `在 ${report.related_recovery.samples} 次无直接命中的调用中，related fallback 找回 ${report.related_recovery.numerator} 次结果。`,
			evidence: report.related_recovery,
		});
	}
	const relatedFollowUp = report.by_result_kind.related.pre_refinement_adoption;
	if (relatedFollowUp.samples > 0) {
		findings.push({
			code: "related_fallback_follow_up",
			severity: relatedFollowUp.numerator === 0 && relatedFollowUp.samples >= 5 ? "warning" : "info",
			summary: `related 结果在下一次搜索前被采用 ${relatedFollowUp.numerator}/${relatedFollowUp.samples} 次。`,
			evidence: relatedFollowUp,
		});
	}
	if (report.empty_result.value !== undefined && report.empty_result.samples >= 5 && report.empty_result.value >= 0.25) {
		findings.push({
			code: "frequent_empty_results",
			severity: "warning",
			summary: `仍有 ${report.empty_result.numerator}/${report.empty_result.samples} 次 grep 没有返回任何结果。`,
			evidence: report.empty_result,
		});
	}
	if (report.limits.result.numerator > 0) {
		findings.push({
			code: "result_limit_pressure",
			severity: "warning",
			summary: `${report.limits.result.numerator}/${report.limits.result.samples} 次调用触发结果条数限制，低排名候选未返回给模型。`,
			evidence: report.limits.result,
		});
	}
	const relatedDrops = report.capacity.dropped_related_results;
	if (relatedDrops.total > 0) {
		findings.push({
			code: "related_limit_pressure",
			severity: "info",
			summary: `${relatedDrops.calls.numerator} 次调用被 related 条数配置静默过滤，共过滤 ${relatedDrops.total} 个候选。`,
			evidence: relatedDrops.calls,
			total: relatedDrops.total,
		});
	}
	const astSkips = report.capacity.ast_skipped_oversized_files;
	if (astSkips.total > 0) {
		findings.push({
			code: "ast_size_limit_pressure",
			severity: "info",
			summary: `${astSkips.calls.numerator} 次调用有文件因 AST 大小限制未解析，共 ${astSkips.total} 个文件。`,
			evidence: astSkips.calls,
			total: astSkips.total,
		});
	}
	const lsp = report.by_source["lsp-symbol"];
	if (lsp !== undefined) {
		findings.push({
			code: "lsp_assistance_observed",
			severity: "info",
			summary: `LSP 参与 ${lsp.candidates} 个模型可见文件候选，其中 ${lsp.pre_refinement_adoption.numerator} 个在下一次搜索前被采用。`,
			evidence: lsp.pre_refinement_adoption,
			total: lsp.candidates,
		});
	}
	return findings;
}

function pressure(calls: readonly CallRecord[], key: string) {
	const observed = calls.flatMap(call => countField(call, key) ?? []);
	return {
		total: observed.reduce((sum, value) => sum + value, 0),
		calls: rateSummary(observed.filter((value) => value > 0).length, observed.length),
	};
}

function truncationRate(calls: readonly CallRecord[], reason: string): RateSummary {
	const observed = calls.flatMap((call) => {
		const reasons = call.fields?.truncation_reasons;
		return Array.isArray(reasons) ? [reasons] : [];
	});
	return rateSummary(observed.filter((reasons) => reasons.includes(reason)).length, observed.length);
}

function observedPositiveRate(calls: readonly CallRecord[], key: string): RateSummary {
	const observed = calls.flatMap((call) => countField(call, key) ?? []);
	return rateSummary(observed.filter((value) => value > 0).length, observed.length);
}

function countSummary(calls: readonly CallRecord[], key: string) {
	return numericSummary(calls.flatMap((call) => countField(call, key) ?? []));
}

function pipelineObservation(call: CallRecord) {
	const textHits = countField(call, "text_hit_count");
	const returnedMatches = countField(call, "returned_match_count");
	const relatedCandidates = countField(call, "returned_related_candidate_count");
	return textHits === undefined || returnedMatches === undefined || relatedCandidates === undefined
		? []
		: [{ textHits, returnedMatches, relatedCandidates }];
}
