import type { CallRecord } from "../../types.ts";
import { callKey, countField, ratio, summarizeGroups } from "../shared.ts";
import { isSearch, type CandidateObservation, type CandidateObservationSet } from "./candidate-observations.ts";

export function summarizeSearchEffectiveness(
	calls: readonly CallRecord[],
	observed: CandidateObservationSet,
) {
	const searchCalls = calls.filter(isSearch);
	const observations = observed.observations.filter((item) => isSearch(item.producer));
	const tools = Map.groupBy(searchCalls, call => call.tool);
	const groups = Map.groupBy(observations, item => item.candidate.group ?? "ungrouped");
	return {
		heuristic: true as const,
		method: "legacy broad candidate use after normalization and unique successful-consumer attribution (10 calls/5 minutes)",
		...statistics(searchCalls, observations),
		by_tool: summarizeGroups(tools, (calls, tool) =>
			statistics(calls, observations.filter(item => item.producer.tool === tool))),
		by_group: summarizeGroups(groups, candidateUse),
	};
}

function statistics(calls: readonly CallRecord[], observations: readonly CandidateObservation[]) {
	const converted = observations.filter(hasConsumer);
	const convertedProducers = new Set(converted.map((item) => callKey(item.producer)));
	const scannedFileCounts = calls.flatMap(call => countField(call, "searched_file_count") ?? []);
	const withCandidates = calls.filter(call => call.candidates?.length).length;
	return {
		calls: calls.length,
		calls_with_candidates: withCandidates,
		calls_with_converted_candidates: calls.filter((call) => convertedProducers.has(callKey(call))).length,
		zero_candidate_calls: calls.length - withCandidates,
		calls_with_scanned_file_count: scannedFileCounts.length,
		scanned_files: scannedFileCounts.reduce((sum, value) => sum + value, 0),
		...candidateUse(observations),
	};
}

function candidateUse(observations: readonly CandidateObservation[]) {
	const converted = observations.filter(hasConsumer);
	const inspected = converted.filter((item) => item.consumer.tool === "read" || item.consumer.tool === "webfetch").length;
	const mutated = converted.filter((item) => item.consumer.tool === "edit" || item.consumer.tool === "write").length;
	return {
		candidates: observations.length,
		converted_candidates: converted.length,
		candidate_conversion_rate: ratio(converted.length, observations.length),
		downstream_inspections: inspected,
		downstream_mutations: mutated,
	};
}

function hasConsumer(observation: CandidateObservation): observation is CandidateObservation & { consumer: CallRecord } {
	return observation.consumer !== undefined;
}
