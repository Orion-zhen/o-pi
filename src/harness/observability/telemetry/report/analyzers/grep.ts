import type { CallRecord } from "../../types.ts";
import { callKey, compare, countField, matchingRate, numericSummary, observedCounts, rateSummary, summarizeGroups } from "../shared.ts";
import type { GrepFinding, GrepFindingCode, RateSummary } from "../types.ts";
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
	const withoutDirect = pathObserved.filter(item => item.textHits === 0);
	const related = withoutDirect.filter(item => item.relatedCandidates > 0).length;
	const empty = withoutDirect.filter(item => item.returnedMatches === 0).length;
	const grepObserved = filterObservations(observed, call => call.tool === "grep");
	const parsedFiles = observedCounts(successful, "parsed_file_count");
	const truncations = successful.flatMap(call => {
		const reasons = call.fields?.truncation_reasons;
		return Array.isArray(reasons) ? [reasons] : [];
	});
	const limit = (reason: string) => matchingRate(truncations, reasons => reasons.includes(reason));
	return {
		heuristic: true as const,
		method: "text_hit_count separates direct matches from zero-hit related fallback; successful downstream read/edit/write calls use the shared unique-attribution windows",
		calls: grepCalls.length,
		successful_calls: successful.length,
		failed_calls: grepCalls.length - successful.length,
		execution_path_observed_calls: pathObserved.length,
		direct_match: rateSummary(pathObserved.length - withoutDirect.length, pathObserved.length),
		related_fallback: rateSummary(related, pathObserved.length),
		empty_result: rateSummary(empty, pathObserved.length),
		related_recovery: rateSummary(related, withoutDirect.length),
		work: {
			searched_files: countSummary(successful, "searched_file_count"),
			searched_bytes: countSummary(successful, "searched_byte_count"),
			text_hits: countSummary(successful, "text_hit_count"),
			parsed_files: numericSummary(parsedFiles),
			ast_augmented_calls: positiveRate(parsedFiles),
			returned_regions: countSummary(successful, "returned_match_count"),
			returned_files: countSummary(successful, "returned_file_count"),
			approx_tokens: countSummary(successful, "approx_token_count"),
		},
		limits: {
			result: limit("result_limit"),
			depth: limit("depth_limit"),
			entries: limit("entry_limit"),
			bytes: limit("byte_limit"),
		},
		capacity: {
			dropped_text_hits: pressure(successful, "dropped_text_hit_count"),
			dropped_related_anchors: pressure(successful, "dropped_related_anchor_count"),
			dropped_related_results: pressure(successful, "dropped_related_result_count"),
			ast_skipped_oversized_files: pressure(successful, "ast_skipped_oversized_file_count"),
		},
		ranking: rankingStatistics(successful, grepObserved),
		by_result_kind: {
			verified: channelStatistics(grepCalls, grepObserved, "verified"),
			related: channelStatistics(grepCalls, grepObserved, "related"),
		},
		by_source: sourceStatistics(grepObserved.observations),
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
	return {
		calls: matches.length,
		candidates: matches.reduce((sum, item) => sum + item.count, 0),
		...adoptionRates(key => {
			const adopted = new Set(attributions.filter(item => item[key]).map(item => callKey(item.producer)));
			return rateSummary(adopted.size, matches.length);
		}),
		downstream_inspections: attributions.filter((item) => item.inspection).length,
		downstream_mutations: attributions.filter((item) => item.mutation).length,
	};
}

function candidateRates(candidates: readonly CandidateObservation[]) {
	return {
		candidates: candidates.length,
		...adoptionRates(key => matchingRate(candidates, item => item[key])),
	};
}

function adoptionRates(rate: (key: "immediate" | "pre_refinement" | "productive") => RateSummary) {
	return {
		immediate_adoption: rate("immediate"),
		pre_refinement_adoption: rate("pre_refinement"),
		productive_adoption: rate("productive"),
	};
}

function sourceStatistics(observations: readonly CandidateObservation[]) {
	const sources = [...new Set(observations.flatMap((item) => item.candidate.sources))].sort(compare);
	return Object.fromEntries(sources.map((source) => {
		const participation = observations.filter((item) => item.candidate.sources.includes(source));
		return [source, candidateRates(participation)] as const;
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
	const replacements = observedCounts(calls, "ranking_mmr_replacement_count");
	const byTier = Map.groupBy(filtered.observations, item => item.candidate.ranking_tier?.toString());
	const bySelection = Map.groupBy(filtered.observations, item => item.candidate.selection);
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
		selection_changed: positiveRate(replacements),
		relevance_prefix_files: countSummary(calls, "ranking_relevance_prefix_file_count"),
		selected_files: countSummary(calls, "ranking_selected_file_count"),
		file_diversity_gain: numericSummary(diversityGains),
		immediate: adoptionWindow(filtered, "file", "immediate"),
		pre_refinement: adoptionWindow(filtered, "file", "pre_refinement"),
		productive: adoptionWindow(filtered, "file", "productive"),
		by_tier: summarizeGroups(byTier, rankingBucket),
		by_selection: summarizeGroups(bySelection, rankingBucket),
	};
}

function rankingBucket(candidates: readonly CandidateObservation[]) {
	const all = rankingScores(candidates);
	const productive = rankingScores(candidates.filter(item => item.productive));
	return {
		...candidateRates(candidates),
		relevance_rank: numericSummary(candidates.flatMap(item => item.candidate.relevance_rank ?? [])),
		rank_promotion: all.promotion,
		productive_rank_promotion: productive.promotion,
		primary_score: all.primary,
		productive_primary_score: productive.primary,
		auxiliary_score: all.auxiliary,
		productive_auxiliary_score: productive.auxiliary,
	};
}

function rankingScores(observations: readonly CandidateObservation[]) {
	const promotions = observations.flatMap(({ candidate }) =>
		candidate.relevance_rank === undefined ? [] : [candidate.relevance_rank - candidate.rank]);
	return {
		promotion: numericSummary(promotions),
		primary: numericSummary(observations.flatMap(item => item.candidate.ranking_score ?? [])),
		auxiliary: numericSummary(observations.flatMap(item => item.candidate.ranking_aux_score ?? [])),
	};
}

function rankingAlgorithm(call: CallRecord): string | undefined {
	const value = call.fields?.["ranking_algorithm"];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function grepFindings(report: ReturnType<typeof grepStatistics>): GrepFinding[] {
	const findings: GrepFinding[] = [];
	function add(code: GrepFindingCode, severity: GrepFinding["severity"], evidence: RateSummary, summary: string, total?: number) {
		findings.push({ code, severity, summary, evidence, ...(total !== undefined && { total }) });
	}
	if (report.calls === 0) {
		add("no_samples", "info", rateSummary(0, 0), "没有 grep 调用，无法评价新版执行链。");
		return findings;
	}
	const { successful_calls: successful, execution_path_observed_calls: observed, ranking } = report;
	if (observed < successful) {
		add("incomplete_pipeline_facts", "warning", rateSummary(observed, successful),
			`只有 ${observed}/${successful} 次成功调用包含完整执行路径事实，相关指标不会纳入其余调用。`);
	}
	if (ranking.unobserved_calls > 0) {
		add("incomplete_ranking_facts", "warning", rateSummary(ranking.observed_calls, successful),
			`只有 ${ranking.observed_calls}/${successful} 次成功调用包含排序算法事实，算法对比不会纳入其余调用。`);
	}
	const relatedSeverity = (rate: RateSummary) => rate.numerator === 0 && rate.samples >= 5 ? "warning" : "info";
	const recovery = report.related_recovery;
	if (recovery.samples > 0) {
		add("related_fallback_recovery", relatedSeverity(recovery), recovery,
			`在 ${recovery.samples} 次无直接命中的调用中，related fallback 找回 ${recovery.numerator} 次结果。`);
	}
	const followUp = report.by_result_kind.related.pre_refinement_adoption;
	if (followUp.samples > 0) {
		add("related_fallback_follow_up", relatedSeverity(followUp), followUp,
			`related 结果在下一次搜索前被采用 ${followUp.numerator}/${followUp.samples} 次。`);
	}
	const empty = report.empty_result;
	if (empty.value !== undefined && empty.samples >= 5 && empty.value >= 0.25) {
		add("frequent_empty_results", "warning", empty,
			`仍有 ${empty.numerator}/${empty.samples} 次 grep 没有返回任何结果。`);
	}
	const limit = report.limits.result;
	if (limit.numerator > 0) {
		add("result_limit_pressure", "warning", limit,
			`${limit.numerator}/${limit.samples} 次调用触发结果条数限制，低排名候选未返回给模型。`);
	}
	const drops = report.capacity.dropped_related_results;
	if (drops.total > 0) {
		add("related_limit_pressure", "info", drops.calls,
			`${drops.calls.numerator} 次调用被 related 条数配置静默过滤，共过滤 ${drops.total} 个候选。`, drops.total);
	}
	const skips = report.capacity.ast_skipped_oversized_files;
	if (skips.total > 0) {
		add("ast_size_limit_pressure", "info", skips.calls,
			`${skips.calls.numerator} 次调用有文件因 AST 大小限制未解析，共 ${skips.total} 个文件。`, skips.total);
	}
	const lsp = report.by_source["lsp-symbol"];
	if (lsp !== undefined) {
		add("lsp_assistance_observed", "info", lsp.pre_refinement_adoption,
			`LSP 参与 ${lsp.candidates} 个模型可见文件候选，其中 ${lsp.pre_refinement_adoption.numerator} 个在下一次搜索前被采用。`, lsp.candidates);
	}
	return findings;
}

function pressure(calls: readonly CallRecord[], key: string) {
	const observed = observedCounts(calls, key);
	return {
		total: observed.reduce((sum, value) => sum + value, 0),
		calls: positiveRate(observed),
	};
}

function positiveRate(values: readonly number[]) {
	return matchingRate(values, value => value > 0);
}

function countSummary(calls: readonly CallRecord[], key: string) {
	return numericSummary(observedCounts(calls, key));
}

function pipelineObservation(call: CallRecord) {
	const textHits = countField(call, "text_hit_count");
	const returnedMatches = countField(call, "returned_match_count");
	const relatedCandidates = countField(call, "returned_related_candidate_count");
	return textHits === undefined || returnedMatches === undefined || relatedCandidates === undefined
		? []
		: [{ textHits, returnedMatches, relatedCandidates }];
}
