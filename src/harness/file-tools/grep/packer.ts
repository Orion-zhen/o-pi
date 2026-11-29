import type { CodeAnalysisCoverage, CodeStructureIssue } from "../../code-index/types.ts";
import { SearchScopeCounts } from "../shared/search-navigation.ts";
import type { RankedRegion } from "./candidates.ts";
import { selectNavigation } from "./navigation.ts";
import {
	GREP_RANKING_ALGORITHM,
	GREP_RELEVANCE_HEAD_SIZE,
	selectRankedRegions,
} from "./ranking.ts";
import type {
	GrepDisplayLine,
	GrepRankingDiagnostics,
	GrepRegion,
	GrepRegionRanking,
	GrepScopeError,
	GrepStats,
	GrepSuccess,
	GrepQueryMode,
	TruncationReason,
} from "./types.ts";

const TRUNCATION_ORDER: readonly TruncationReason[] = [
	"depth_limit",
	"entry_limit",
	"byte_limit",
	"result_limit",
];

type SelectionCandidate = RankedRegion & { readonly relevanceRank: number };

export interface GrepPackInput {
	query: string;
	queryMode: GrepQueryMode;
	paths: [string, ...string[]];
	scopeErrors: GrepScopeError[];
	regions: readonly RankedRegion[];
	analysis: readonly CodeAnalysisCoverage[];
	structureIssues: readonly CodeStructureIssue[];
	stats: Omit<GrepStats, "dropped_related_results">;
	truncationReasons: readonly TruncationReason[];
	incomplete: readonly string[];
	resultLimit: number;
	relatedResultLimit: number;
	regionalDisplayLimit: number;
}

/** 先保留 relevance head，再从同 tier 候选中选择互补结果。 */
export function packGrepResults(input: GrepPackInput): GrepSuccess {
	const limited = limitRelatedResults(input.regions, input.relatedResultLimit);
	const candidates = limited.regions.map((region, index) => ({ ...region, relevanceRank: index + 1 }));
	const selected = selectRankedRegions(candidates, input.resultLimit);
	const regions = selected
		.map((candidate, index) => publicRegion(candidate, input.regionalDisplayLimit, index < GREP_RELEVANCE_HEAD_SIZE));
	const reasons = orderedReasons([
		...input.truncationReasons,
		...(candidates.length > regions.length ? ["result_limit" as const] : []),
	]);
	const ranking = rankingDiagnostics(input.regions, candidates, selected, input.resultLimit);
	const result = createSuccess(input, candidates.length, regions, reasons, limited.dropped, ranking);
	if (reasons.length > 0) {
		const counts = new SearchScopeCounts();
		const scopes = [...input.paths].sort((a, b) => b.length - a.length);
		for (const candidate of candidates) {
			const scope = scopes.find((scope) => scope === "." || candidate.path === scope || candidate.path.startsWith(scope.endsWith("/") ? scope : `${scope}/`));
			if (scope !== undefined) counts.add(scope, candidate.path, true);
		}
		result.navigation = { narrow: counts.result(), incomplete: input.incomplete };
	}
	return result;
}

function limitRelatedResults(
	regions: readonly RankedRegion[],
	limit: number,
): { regions: RankedRegion[]; dropped: number } {
	const result: RankedRegion[] = [];
	let related = 0;
	let dropped = 0;
	for (const region of regions) {
		if (region.queryMatch === "semantic") {
			if (related >= limit) {
				dropped += 1;
				continue;
			}
			related += 1;
		}
		result.push(region);
	}
	return { regions: result, dropped };
}

function publicRegion(candidate: RankedRegion, displayLimit: number, navigation: boolean): GrepRegion {
	const displayLines = candidate.queryMatch === "verified"
		? representativeLines(candidate.displayLines, displayLimit)
		: candidate.displayLines.slice(0, displayLimit);
	const roles = [
		candidate.symbolRole === "enclosing" ? "occurrence" : candidate.symbolRole,
		candidate.authority,
	].filter((value): value is string => value !== undefined);
	return {
		path: candidate.path,
		start_line: candidate.startLine,
		end_line: candidate.endLine,
		kind: candidate.kind,
		...(!navigation || candidate.navigation === undefined || candidate.navigation.length === 0 ? {} : { navigation: selectNavigation(candidate.navigation) }),
		...(candidate.relationStatus === undefined ? {} : { relation_status: candidate.relationStatus }),
		...(candidate.symbol === undefined ? {} : { symbol: candidate.symbol }),
		...(candidate.enclosingSymbol === undefined ? {} : { enclosing_symbol: candidate.enclosingSymbol }),
		...(candidate.context === undefined ? {} : { context: boundedDeclaration(candidate.context) }),
		...(candidate.context !== undefined || candidate.declaration === undefined ? {} : { declaration: boundedDeclaration(candidate.declaration) }),
		query_match: candidate.queryMatch === "verified" ? "verified" : "semantic",
		...(roles.length === 0 ? {} : { roles: unique(roles) }),
		matched_by: [...candidate.matchedBy],
		sources: candidate.evidence === undefined ? [] : [candidate.evidence.source],
		...(candidate.matchLines.length === 0 ? {} : { match_lines: [...candidate.matchLines] }),
		...(displayLines.length === 0 ? {} : { display_lines: displayLines.map((line) => ({ ...line })) }),
	};
}

function representativeLines(lines: readonly GrepDisplayLine[], limit: number): GrepDisplayLine[] {
	if (lines.length <= limit) return [...lines];
	if (limit <= 1) return lines.slice(0, 1);
	const selected = new Map<number, GrepDisplayLine>();
	for (let index = 0; index < limit; index += 1) {
		const line = lines[Math.round(index * (lines.length - 1) / (limit - 1))];
		if (line !== undefined) selected.set(line.line, line);
	}
	return [...selected.values()].sort((left, right) => left.line - right.line);
}

function createSuccess(
	input: GrepPackInput,
	totalCandidates: number,
	regions: readonly GrepRegion[],
	reasons: readonly TruncationReason[],
	droppedRelatedResults: number,
	ranking: GrepRankingDiagnostics,
): GrepSuccess {
	return {
		status: "success",
		query: input.query,
		query_mode: input.queryMode,
		path: input.paths[0],
		paths: input.paths,
		...(input.scopeErrors.length > 0 && { scope_errors: input.scopeErrors }),
		total_candidates: totalCandidates,
		returned_regions: regions.length,
		returned_files: new Set(regions.map((region) => region.path)).size,
		stats: { ...input.stats, dropped_related_results: droppedRelatedResults },
		truncated_by: [...reasons],
		regions: [...regions],
		ranking,
		...(input.analysis.length > 0 && { analysis: input.analysis }),
		...(input.structureIssues.length > 0 && { structure_issues: input.structureIssues }),
	};
}

function rankingDiagnostics(
	allCandidates: readonly RankedRegion[],
	eligible: readonly SelectionCandidate[],
	selected: readonly SelectionCandidate[],
	limit: number,
): GrepRankingDiagnostics {
	const target = Math.min(limit, eligible.length);
	const headCount = Math.min(GREP_RELEVANCE_HEAD_SIZE, target);
	const baseline = eligible.slice(0, target);
	const baselineIds = new Set(baseline.map((candidate) => candidate.id));
	const regions: GrepRegionRanking[] = selected.map((candidate) => {
		const rank = candidate.relevanceRank;
		return {
			relevance_rank: rank,
			tier: candidate.tier,
			primary_score: candidate.fieldScore,
			auxiliary_score: candidate.evidenceScore,
			selection: rank <= headCount ? "head" : "mmr",
		};
	});
	const tiers = new Set(eligible.map((candidate) => candidate.tier));
	const topTier = eligible[0]?.tier;
	return {
		algorithm: GREP_RANKING_ALGORITHM,
		candidate_count: allCandidates.length,
		eligible_candidate_count: eligible.length,
		selected_candidate_count: selected.length,
		relevance_head_size: headCount,
		tier_count: tiers.size,
		top_tier_candidate_count: topTier === undefined
			? 0
			: eligible.filter((candidate) => candidate.tier === topTier).length,
		mmr_selected_count: regions.filter((region) => region.selection === "mmr").length,
		mmr_replacement_count: selected.filter((candidate) => !baselineIds.has(candidate.id)).length,
		relevance_prefix_file_count: uniqueFileCount(baseline),
		selected_file_count: uniqueFileCount(selected),
		regions,
	};
}

function uniqueFileCount(regions: readonly RankedRegion[]): number {
	return new Set(regions.map((region) => region.path)).size;
}

function orderedReasons(reasons: readonly TruncationReason[]): TruncationReason[] {
	const present = new Set(reasons);
	return TRUNCATION_ORDER.filter((reason) => present.has(reason));
}

function unique<T>(values: readonly T[]): T[] {
	return [...new Set(values)];
}

function boundedDeclaration(value: string): string {
	const points = [...value];
	return points.length <= 240 ? value : `${points.slice(0, 237).join("")}...`;
}
