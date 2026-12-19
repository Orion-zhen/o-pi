import type { Candidate } from "../../types.ts";
import { callKey, ratio } from "../shared.ts";
import { filterObservations, type CandidateLevel, type CandidateObservationSet } from "./candidate-observations.ts";

function atRankingCutoffs<T>(measure: (k: number) => T) {
	const at = <K extends number>(k: K) => ({ ...measure(k), k });
	return [at(1), at(3), at(5), at(10)] as const;
}

export function summarizeCandidateRanking(observed: CandidateObservationSet) {
	const tools = [...new Set(observed.producers.map((call) => call.tool))].sort();
	return {
		heuristic: true as const,
		method: "successful read/edit/write/webfetch consumers are uniquely attributed by range overlap, file match, producer recency, rank, and range specificity; broad retains the 10-call/5-minute window",
		participation_note: "source participation overlaps and must not be added; exclusive productive adoption is a lower bound and participation is an upper bound",
		...statistics(observed),
		by_tool: Object.fromEntries(tools.map((tool) => [tool, statistics(filterObservations(observed, call => call.tool === tool))] as const)),
	};
}

function statistics(observed: CandidateObservationSet) {
	const fileLevel = levelStatistics(observed, "file");
	return {
		producer_calls: observed.producers.length,
		candidates: observed.observations.length,
		file_level: fileLevel,
		region_level: levelStatistics(observed, "region"),
		by_source: statisticsBySource(observed, exactSources),
		by_source_family: statisticsBySource(observed, sourceFamilies),
		output_efficiency: outputEfficiency(observed, fileLevel.immediate.adopted_lists),
	};
}

function levelStatistics(observed: CandidateObservationSet, level: CandidateLevel) {
	const producerItems = observed.producer_observations.filter(item => level === "file" || item.regions.length > 0);
	const candidateObservations = level === "file" ? observed.observations : observed.region_observations;
	const novel = candidateObservations.filter((item) => item.candidate.novel);
	const novelImmediate = novel.filter((item) => item.immediate).length;
	const novelProductive = novel.filter((item) => item.productive).length;
	const preProducers = new Set(candidateObservations.filter(item => item.pre_refinement).map(item => item.producer));
	const refined = producerItems.filter(item => item.next_search_index !== undefined);
	const abandoned = refined.filter(item => !preProducers.has(item.producer)).length;
	return {
		producer_calls: producerItems.length,
		exposures: candidateObservations.length,
		immediate: adoptionWindow(observed, level, "immediate"),
		pre_refinement: adoptionWindow(observed, level, "pre_refinement"),
		broad: adoptionWindow(observed, level, "broad"),
		productive: adoptionWindow(observed, level, "productive"),
		actions: {
			inspection: candidateObservations.filter((item) => item.inspection).length,
			mutation: candidateObservations.filter((item) => item.mutation).length,
			productive: candidateObservations.filter((item) => item.productive).length,
			inspection_only: candidateObservations.filter((item) => item.inspection && !item.productive).length,
		},
		novelty: {
			novel_exposures: novel.length,
			novel_exposure_rate: ratio(novel.length, candidateObservations.length),
			novel_immediate_adopted: novelImmediate,
			novel_immediate_adoption_rate: ratio(novelImmediate, novel.length),
			novel_productive: novelProductive,
			novel_productive_adoption_rate: ratio(novelProductive, novel.length),
			prior_known_exposures: candidateObservations.length - novel.length,
			prior_known_rate: ratio(candidateObservations.length - novel.length, candidateObservations.length),
		},
		search_abandonment: abandoned,
		search_abandonment_rate: ratio(abandoned, refined.length),
	};
}

export function adoptionWindow(
	observed: CandidateObservationSet, level: CandidateLevel, window: "immediate" | "pre_refinement" | "broad" | "productive",
) {
	const producers = level === "file" ? observed.producers : observed.producer_observations.filter(item => item.regions.length > 0).map(item => item.producer);
	const attributions = level === "region" && window === "productive" ? [] : observed.attributions.filter(item => item[window]);
	const unknownLists = level === "file" ? 0 : new Set(attributions.filter(item => item.region_unknown).map(item => item.producer)).size;
	const events = level === "file" ? attributions.map(item => item.file) : attributions.flatMap(item => item.region ?? []);
	const grouped = Map.groupBy(new Set(events), event => event.producer);
	const ranks = producers.map(producer => grouped.get(producer)?.map(item => item.candidate.rank) ?? []);
	const bestRanks = ranks.map(values => values.reduce((minimum, rank) => Math.min(minimum, rank), Infinity));
	return {
		lists: producers.length,
		adopted_lists: grouped.size,
		adoption_rate: ratio(grouped.size, producers.length),
		unknown_lists: unknownLists,
		hit_at_k: atRankingCutoffs(k => {
			const converted = bestRanks.filter(rank => rank <= k).length;
			return { lists: producers.length, converted_lists: converted, rate: ratio(converted, producers.length) };
		}),
		mrr: {
			samples: producers.length,
			value: ratio(bestRanks.reduce((sum, rank) => sum + 1 / rank, 0), producers.length),
		},
		ndcg_at_k: atRankingCutoffs((k) => ndcgAtK(k, ranks)),
		retention_at_k: atRankingCutoffs((k) => {
			const retained = events.filter((event) => event.candidate.rank <= k).length;
			return { adopted_events: events.length, retained_events: retained, rate: ratio(retained, events.length) };
		}),
	};
}

function ndcgAtK(k: number, ranksByProducer: readonly (readonly number[])[]) {
	let total = 0;
	for (const ranks of ranksByProducer) {
		const dcg = ranks.reduce((sum, rank) => rank <= k ? sum + discountedGain(rank) : sum, 0);
		const ideal = ranks.slice(0, k).reduce((sum, _, index) => sum + discountedGain(index + 1), 0);
		total += ratio(dcg, ideal);
	}
	return { lists: ranksByProducer.length, value: ratio(total, ranksByProducer.length) };
}

function discountedGain(rank: number): number {
	return 1 / Math.log2(rank + 1);
}

function statisticsBySource(
	observed: CandidateObservationSet,
	sourcesFor: (candidate: Candidate) => readonly string[],
) {
	const candidates = observed.observations.map(({ candidate, productive }) => ({ sources: sourcesFor(candidate), productive }));
	const names = [...new Set(candidates.flatMap(item => item.sources))].sort();
	return Object.fromEntries(names.map((name) => {
		const participation = candidates.filter(item => item.sources.includes(name));
		const exclusive = participation.filter(item => item.sources.length === 1);
		const participationProductive = participation.filter((item) => item.productive).length;
		const exclusiveProductive = exclusive.filter((item) => item.productive).length;
		const redundant = participation.length - exclusive.length;
		return [name, {
			participation_exposures: participation.length,
			participation_productive: participationProductive,
			participation_productive_rate: ratio(participationProductive, participation.length),
			exclusive_exposures: exclusive.length,
			exclusive_productive: exclusiveProductive,
			exclusive_productive_rate: ratio(exclusiveProductive, exclusive.length),
			redundant_exposures: redundant,
			redundancy_rate: ratio(redundant, participation.length),
		}] as const;
	}));
}

function outputEfficiency(observed: CandidateObservationSet, immediate: number) {
	const producerKeys = new Set(observed.producers.map(callKey));
	const preAdopted = new Set(observed.attributions.filter((item) => item.pre_refinement).map((item) => callKey(item.producer)));
	const productive = new Set(observed.attributions.filter((item) => item.productive).map((item) => callKey(item.producer)));
	const chars = observed.producers.reduce((sum, call) => sum + call.output_chars, 0);
	const noActionChars = observed.producers.filter((call) => !preAdopted.has(callKey(call))).reduce((sum, call) => sum + call.output_chars, 0);
	return {
		producer_calls: producerKeys.size,
		output_chars: chars,
		immediate_adopted_lists: immediate,
		productive_adopted_lists: productive.size,
		immediate_adopted_lists_per_1000_chars: ratio(immediate * 1000, chars),
		productive_adopted_lists_per_1000_chars: ratio(productive.size * 1000, chars),
		...(productive.size === 0 ? {} : { chars_per_productive_adopted_list: chars / productive.size }),
		no_action_output_chars: noActionChars,
		no_action_output_share: ratio(noActionChars, chars),
	};
}

function exactSources(candidate: Candidate): readonly string[] {
	return candidate.sources.length === 0 ? ["unknown"] : candidate.sources;
}

function sourceFamilies(candidate: Candidate): readonly string[] {
	return [...new Set(exactSources(candidate).map((source) => {
		if (source === "lsp" || source.startsWith("lsp-")) return "lsp";
		return source;
	}))];
}
