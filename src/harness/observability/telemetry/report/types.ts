import type { aggregateTelemetry } from "./aggregate.ts";
import type { createLiveTelemetryReport } from "./live.ts";

export interface TelemetryReportQuery {
	tools?: string[];
	git_commits?: string[];
	git_dirty?: boolean[];
	from?: string;
	to?: string;
}

export interface NumericSummary {
	samples: number;
	min?: number;
	max?: number;
	mean?: number;
	p50?: number;
	p95?: number;
}

export interface RateSummary {
	numerator: number;
	samples: number;
	value?: number;
}

export type GrepFindingCode =
	| "no_samples"
	| "incomplete_pipeline_facts"
	| "incomplete_ranking_facts"
	| "related_fallback_recovery"
	| "related_fallback_follow_up"
	| "frequent_empty_results"
	| "result_limit_pressure"
	| "related_limit_pressure"
	| "ast_size_limit_pressure"
	| "lsp_assistance_observed";

export interface GrepFinding {
	code: GrepFindingCode;
	severity: "info" | "warning";
	summary: string;
	evidence: RateSummary;
	total?: number;
}

export type TelemetryReport = ReturnType<typeof aggregateTelemetry>;
export type LiveTelemetryReport = ReturnType<typeof createLiveTelemetryReport>;
export type ToolStatistics = TelemetryReport["tools"][number];
export type EditReport = TelemetryReport["edit"];

export type CandidateRankingReport = TelemetryReport["candidate_ranking"];
export type CandidateLevelStatistics = CandidateRankingReport["file_level"];
export type AdoptionWindowStatistics = CandidateLevelStatistics["immediate"];
export type SourceContributionStatistics = CandidateRankingReport["by_source"][string];
export type OutputEfficiencyStatistics = CandidateRankingReport["output_efficiency"];

export type SearchEffectivenessReport = TelemetryReport["search_effectiveness"];
export type SearchEffectivenessStatistics = SearchEffectivenessReport["by_tool"][string];
export type SearchCandidateUse = SearchEffectivenessReport["by_group"][string];

export type GrepReport = TelemetryReport["grep"];
export type GrepRankingReport = GrepReport["ranking"];
export type GrepRankingAlgorithmStatistics = GrepRankingReport["by_algorithm"][string];
export type GrepRankingBucketStatistics = GrepRankingAlgorithmStatistics["by_tier"][string];
export type GrepCandidateChannelStatistics = GrepReport["by_result_kind"]["verified"];
export type GrepSourceStatistics = GrepReport["by_source"][string];
export type GrepPressureStatistics = GrepReport["capacity"]["dropped_text_hits"];
