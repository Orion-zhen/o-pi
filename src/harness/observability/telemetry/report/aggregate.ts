import type { CallRecord, RunRecord, TelemetryRecord } from "../types.ts";
import { collectCandidateObservations } from "./analyzers/candidate-observations.ts";
import { summarizeCandidateRanking } from "./analyzers/candidate-ranking.ts";
import { analyzeEdits } from "./analyzers/edit.ts";
import { summarizeGrep } from "./analyzers/grep.ts";
import { summarizeSearchEffectiveness } from "./analyzers/search-effectiveness.ts";
import { compare, frequency, matchingRate, numericField, numericSummary, rateSummary, type RunCalls } from "./shared.ts";
import type { TelemetryReportQuery } from "./types.ts";

interface AggregateTelemetryOptions {
	query: TelemetryReportQuery;
	inputFiles: string[];
	invalidLines: number;
}

export function collectTelemetry(records: readonly TelemetryRecord[], query?: TelemetryReportQuery) {
	const runs = records.filter(record => record.type === "run").filter(run => !query || matchesRun(run, query));
	if (query) runs.sort((a, b) => compare(a.at, b.at));
	const byRun = new Map<string, RunCalls>(runs.map(run => [run.run_id, { cwd: run.cwd, calls: [] }]));
	const calls: CallRecord[] = [];
	for (const call of records) {
		if (call.type !== "call") continue;
		const run = byRun.get(call.run_id);
		if (!run || (query && !matchesCall(call, query))) continue;
		calls.push(call);
		// 脚本子调用计入工具统计，但不参与模型决策分析。
		if (call.parent_call_id === undefined) run.calls.push(call);
	}
	const modelRuns = [...byRun.values()];
	for (const run of modelRuns) run.calls.sort((a, b) => a.call_index - b.call_index || compare(a.at, b.at));
	const tools = [...Map.groupBy(calls, call => call.tool)].sort(([a], [b]) => compare(a, b))
		.map(([tool, group]) => toolStatistics(tool, group));
	return { runs, calls: calls.length, tools, modelRuns, modelCalls: modelRuns.flatMap(run => run.calls) };
}

export function aggregateTelemetry(records: readonly TelemetryRecord[], options: AggregateTelemetryOptions) {
	const { query } = options;
	const { runs, calls, tools, modelRuns, modelCalls } = collectTelemetry(records, query);
	const candidateObservations = collectCandidateObservations(modelRuns, "offline");
	return {
		metadata: {
			generated_at: new Date().toISOString(),
			input_files: [...options.inputFiles],
			parsed_records: records.length,
			invalid_lines: options.invalidLines,
		},
		query,
		inventory: {
			runs: runs.length,
			sessions: new Set(runs.map((run) => run.session_id)).size,
			calls,
			tools: tools.length,
		},
		runs,
		tools: tools.map(({ summary, calls, scopeErrors, fanouts }) => ({
			...summary,
			input_path_count: numericFieldSummary(calls, "input_path_count"),
			scope_count: numericFieldSummary(calls, "scope_count"),
			scope_error_calls: scopeErrors.filter(count => count > 0).length,
			repair: {
				...summary.repair,
				observed_calls: summary.repair.repaired_rate.samples,
				fanout_scopes: numericSummary(fanouts.map(fanout => fanout.count)),
				fanout_separators: frequency(fanouts.map(fanout => fanout.separator)),
			},
		})),
		edit: analyzeEdits(modelRuns),
		grep: summarizeGrep(modelCalls, candidateObservations),
		search_effectiveness: summarizeSearchEffectiveness(modelCalls, candidateObservations),
		candidate_ranking: summarizeCandidateRanking(candidateObservations),
	};
}

function toolStatistics(tool: string, calls: readonly CallRecord[]) {
	const errors = calls.filter(call => call.status === "error");
	const repairs = calls.flatMap(call => call.repair ?? []);
	const fanouts = repairs.flatMap(repair => repair.fanout ?? []);
	const scopeErrors = calls.map(call => numericField(call, "scope_error_count") ?? 0);
	const multiScope = (call: CallRecord) => (numericField(call, "input_path_count") ?? 0) > 1
		|| (numericField(call, "scope_count") ?? 0) > 1;
	const summary = {
		tool,
		calls: calls.length,
		success_rate: matchingRate(calls, call => call.status === "success"),
		error_rate: rateSummary(errors.length, calls.length),
		duration_ms: numericSummary(calls.flatMap((call) => call.duration_ms ?? [])),
		output_chars: numericSummary(calls.map((call) => call.output_chars)),
		truncation_rate: matchingRate(calls, call => call.truncated === true),
		error_codes: frequency(errors.flatMap(call => call.error?.code ?? [])),
		multi_scope_calls: calls.filter(multiScope).length,
		scope_errors: scopeErrors.reduce((sum, value) => sum + value, 0),
		repair: {
			repaired_rate: matchingRate(repairs, repair => repair.status === "repaired"),
			operations: frequency(repairs.flatMap(repair => repair.operations)),
			fanout_calls: fanouts.length,
		},
	};
	return { summary, calls, scopeErrors, fanouts };
}

function numericFieldSummary(calls: readonly CallRecord[], key: string) {
	return numericSummary(calls.flatMap((call) => numericField(call, key) ?? []));
}

function matchesRun(run: RunRecord, query: TelemetryReportQuery): boolean {
	return includes(query.git_commits, run.git?.commit)
		&& (query.git_dirty === undefined || (run.git !== undefined && query.git_dirty.includes(run.git.dirty)));
}

function matchesCall(call: CallRecord, query: TelemetryReportQuery): boolean {
	return includes(query.tools, call.tool)
		&& (query.from === undefined || call.at >= query.from)
		&& (query.to === undefined || call.at <= query.to);
}

function includes(values: readonly string[] | undefined, value: string | undefined): boolean {
	return values === undefined || (value !== undefined && values.includes(value));
}
