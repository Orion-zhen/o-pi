import { Type, type Static } from "typebox";
import { analysisCoverage, codeNavigation, relationStatus, structureIssue } from "../../code-index/result-schema.ts";
import { scopeErrorSchema } from "../shared/errors.ts";
import { searchNavigationSchema } from "../shared/search-navigation.ts";
import type { grepParameters } from "./schema.ts";

export type GrepParams = Static<typeof grepParameters>;
export type GrepQueryMode = NonNullable<GrepParams["mode"]>;

const matchedBy = Type.Enum(["exact-qualified-symbol", "exact-symbol", "symbol-prefix", "literal", "regex", "lexical", "related"]);
const truncation = Type.Enum(["depth_limit", "entry_limit", "byte_limit", "result_limit"]);
const skipped = Type.Partial(Type.Object({
	binary: Type.Number(), invalid_utf8: Type.Number(), access_denied: Type.Number(), too_large: Type.Number(), changed: Type.Number(),
}));
export const grepStatsSchema = Type.Object({
	traversed_entries: Type.Number(),
	searched_files: Type.Number(),
	searched_bytes: Type.Number(),
	text_hits: Type.Number(),
	parsed_files: Type.Number(),
	dropped_text_hits: Type.Number(),
	dropped_related_anchors: Type.Number(),
	dropped_related_results: Type.Number(),
	ast_skipped_oversized_files: Type.Number(),
	skipped_files: Type.Optional(skipped),
});

const displayLine = Type.Object({ line: Type.Number(), text: Type.String(), type: Type.Enum(["match", "evidence"]) });
export const grepRegionSchema = Type.Object({
	path: Type.String(), start_line: Type.Number(), end_line: Type.Number(), kind: Type.String(),
	symbol: Type.Optional(Type.String()),
	enclosing_symbol: Type.Optional(Type.String()),
	context: Type.Optional(Type.String()),
	declaration: Type.Optional(Type.String()),
	query_match: Type.Enum(["verified", "semantic"]),
	roles: Type.Optional(Type.Array(Type.String())),
	matched_by: Type.Array(matchedBy),
	sources: Type.Array(Type.String()),
	match_lines: Type.Optional(Type.Array(Type.Number())),
	display_lines: Type.Optional(Type.Array(displayLine)),
	navigation: Type.Optional(Type.Immutable(Type.Array(codeNavigation))),
	relation_status: Type.Optional(relationStatus),
});

const regionRanking = Type.Object({
	relevance_rank: Type.Number(), tier: Type.Number(),
	primary_score: Type.Number(), auxiliary_score: Type.Number(), selection: Type.Enum(["head", "mmr"]),
});
const ranking = Type.Object({
	algorithm: Type.String(),
	candidate_count: Type.Number(),
	eligible_candidate_count: Type.Number(),
	selected_candidate_count: Type.Number(),
	relevance_head_size: Type.Number(),
	tier_count: Type.Number(),
	top_tier_candidate_count: Type.Number(),
	mmr_selected_count: Type.Number(),
	mmr_replacement_count: Type.Number(),
	relevance_prefix_file_count: Type.Number(),
	selected_file_count: Type.Number(),
	regions: Type.Array(regionRanking),
});

export const grepResultSchema = Type.Object({
	status: Type.Literal("success"), query: Type.String(), query_mode: Type.Enum(["regex", "literal"]),
	path: Type.String(), paths: Type.Array(Type.String()),
	scope_errors: Type.Optional(Type.Array(scopeErrorSchema)),
	total_candidates: Type.Number(), returned_regions: Type.Number(), returned_files: Type.Number(),
	stats: grepStatsSchema,
	truncated_by: Type.Array(truncation),
	navigation: Type.Optional(searchNavigationSchema),
	regions: Type.Array(grepRegionSchema),
	ranking,
	analysis: Type.Optional(Type.Immutable(Type.Array(analysisCoverage))),
	structure_issues: Type.Optional(Type.Immutable(Type.Array(structureIssue))),
});

export type GrepMatchedBy = Static<typeof matchedBy>;
export type TruncationReason = Static<typeof truncation>;
export type GrepSkippedFiles = Static<typeof skipped>;
export type GrepStats = Static<typeof grepStatsSchema>;
export type GrepDisplayLine = Static<typeof displayLine>;
export type GrepRegion = Static<typeof grepRegionSchema>;
export type GrepScopeError = Static<typeof scopeErrorSchema>;
export type GrepRegionRanking = Static<typeof regionRanking>;
export type GrepRankingDiagnostics = Static<typeof ranking>;
export type GrepSuccess = Static<typeof grepResultSchema>;
export type GrepDetails = GrepSuccess & { approx_tokens: number };
