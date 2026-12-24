import type { CallRecord } from "../../types.ts";
import { callKey, observedCounts, ratio, summarizeGroups } from "../shared.ts";
import { isSearch, type CandidateObservation, type CandidateObservationSet } from "./candidate-observations.ts";

function searchData(calls: readonly CallRecord[], observed: CandidateObservationSet) {
	const searchCalls = calls.filter(isSearch);
	const observations = observed.observations.filter(item => isSearch(item.producer));
	const tools = Map.groupBy(searchCalls, call => call.tool);
	const byTool = Map.groupBy(observations, item => item.producer.tool);
	return { searchCalls, observations, tools, byTool };
}

export function summarizeLiveSearch(calls: readonly CallRecord[], observed: CandidateObservationSet) {
	const { searchCalls, observations, tools, byTool } = searchData(calls, observed);
	return {
		...statistics(searchCalls, observations).summary,
		by_tool: summarizeGroups(tools, (group, tool) => ({
			calls: group.length, ...conversion(byTool.get(tool) ?? []).summary,
		})),
	};
}

export function summarizeSearchEffectiveness(calls: readonly CallRecord[], observed: CandidateObservationSet) {
	const { searchCalls, observations, tools, byTool } = searchData(calls, observed);
	const groups = Map.groupBy(observations, item => item.candidate.group ?? "ungrouped");
	return {
		heuristic: true as const,
		method: "legacy broad candidate use after normalization and unique successful-consumer attribution (10 calls/5 minutes)",
		...details(searchCalls, observations),
		by_tool: summarizeGroups(tools, (group, tool) => details(group, byTool.get(tool) ?? [])),
		by_group: summarizeGroups(groups, items => candidateUse(items).summary),
	};
}

function details(calls: readonly CallRecord[], observations: readonly CandidateObservation[]) {
	const { summary, converted, scannedFileCounts } = statistics(calls, observations);
	const convertedProducers = new Set(converted.map(item => callKey(item.producer)));
	return {
		...summary,
		calls_with_converted_candidates: calls.filter(call => convertedProducers.has(callKey(call))).length,
		calls_with_scanned_file_count: scannedFileCounts.length,
	};
}

function statistics(calls: readonly CallRecord[], observations: readonly CandidateObservation[]) {
	const { converted, summary } = candidateUse(observations);
	const scannedFileCounts = observedCounts(calls, "searched_file_count");
	const withCandidates = calls.filter(call => call.candidates?.length).length;
	return { converted, scannedFileCounts, summary: {
		calls: calls.length,
		calls_with_candidates: withCandidates,
		zero_candidate_calls: calls.length - withCandidates,
		scanned_files: scannedFileCounts.reduce((sum, value) => sum + value, 0),
		...summary,
	} };
}

function candidateUse(observations: readonly CandidateObservation[]) {
	const { converted, summary } = conversion(observations);
	return { converted, summary: {
		...summary,
		downstream_inspections: converted.filter(({ consumer }) => consumer?.tool === "read" || consumer?.tool === "webfetch").length,
		downstream_mutations: converted.filter(({ consumer }) => consumer?.tool === "edit" || consumer?.tool === "write").length,
	} };
}

function conversion(observations: readonly CandidateObservation[]) {
	const converted = observations.filter(item => item.consumer !== undefined);
	return { converted, summary: {
		candidates: observations.length,
		converted_candidates: converted.length,
		candidate_conversion_rate: ratio(converted.length, observations.length),
	} };
}
