import { callKey, ratio } from "../shared.ts";
import { filterObservations, type CandidateLevel, type CandidateObservationSet } from "./candidate-observations.ts";

function atRankingCutoffs<T>(measure: (k: number) => T) {
	const at = <K extends number>(k: K) => ({ ...measure(k), k });
	return [at(1), at(3), at(5), at(10)] as const;
}

export function summarizeLiveCandidates(observed: CandidateObservationSet) {
	const lists = observed.producers.length;
	// 即时窗口内每个列表最多采用一个候选，无需再按列表取最佳名次。
	const ranks = observed.attributions.filter(item => item.immediate).map(item => item.file.candidate.rank);
	const output = outputSummary(observed);
	return {
		producer_calls: lists,
		candidates: observed.observations.length,
		file_level: {
			immediate: { ...adoptionSummary(lists, ranks.length), mrr: meanReciprocalRank(ranks, lists) },
			pre_refinement: adoptionSummary(lists, output.preAdopted),
			productive: adoptionSummary(lists, output.productive),
		},
		by_source: Object.fromEntries(sourceContributions(observed)),
		output_efficiency: output.summary,
	};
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
		by_source: Object.fromEntries(sourceContributions(observed).map(([name, stats]) => {
			const redundant = stats.participation_exposures - stats.exclusive_exposures;
			return [name, {
				...stats,
				exclusive_productive_rate: ratio(stats.exclusive_productive, stats.exclusive_exposures),
				redundant_exposures: redundant,
				redundancy_rate: ratio(redundant, stats.participation_exposures),
			}] as const;
		})),
		output_efficiency: outputEfficiency(observed, fileLevel.immediate.adopted_lists),
	};
}

function levelStatistics(observed: CandidateObservationSet, level: CandidateLevel) {
	const producerItems = observed.producer_observations.filter(item => level === "file" || item.regions.length > 0);
	const candidateObservations = level === "file" ? observed.observations : producerItems.flatMap(item => item.regions);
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

function adoptionSummary(lists: number, adopted: number) {
	return { lists, adopted_lists: adopted, adoption_rate: ratio(adopted, lists) };
}

export function fileAdoption(observed: CandidateObservationSet, window: "immediate" | "productive") {
	const adopted = new Set(observed.attributions.filter(item => item[window]).map(item => item.producer));
	return adoptionSummary(observed.producers.length, adopted.size);
}

function meanReciprocalRank(bestRanks: number[], samples: number) {
	return { samples, value: ratio(bestRanks.reduce((sum, rank) => sum + 1 / rank, 0), samples) };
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
		...adoptionSummary(producers.length, grouped.size),
		unknown_lists: unknownLists,
		hit_at_k: atRankingCutoffs(k => {
			const converted = bestRanks.filter(rank => rank <= k).length;
			return { lists: producers.length, converted_lists: converted, rate: ratio(converted, producers.length) };
		}),
		mrr: meanReciprocalRank(bestRanks, producers.length),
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

function sourceContributions(observed: CandidateObservationSet) {
	const candidates = observed.observations.map(({ candidate, productive }) => ({
		sources: candidate.sources.length ? candidate.sources : ["unknown"], productive,
	}));
	const names = [...new Set(candidates.flatMap(item => item.sources))].sort();
	return names.map((name) => {
		const participation = candidates.filter(item => item.sources.includes(name));
		const exclusive = participation.filter(item => item.sources.length === 1);
		const participationProductive = participation.filter((item) => item.productive).length;
		const exclusiveProductive = exclusive.filter((item) => item.productive).length;
		return [name, {
			participation_exposures: participation.length,
			participation_productive: participationProductive,
			participation_productive_rate: ratio(participationProductive, participation.length),
			exclusive_exposures: exclusive.length,
			exclusive_productive: exclusiveProductive,
		}] as const;
	});
}

function outputEfficiency(observed: CandidateObservationSet, immediate: number) {
	const producerKeys = new Set(observed.producers.map(callKey));
	const { chars, noActionChars, productive, summary } = outputSummary(observed);
	return {
		...summary,
		producer_calls: producerKeys.size,
		output_chars: chars,
		immediate_adopted_lists: immediate,
		productive_adopted_lists: productive,
		immediate_adopted_lists_per_1000_chars: ratio(immediate * 1000, chars),
		...(productive === 0 ? {} : { chars_per_productive_adopted_list: chars / productive }),
		no_action_output_chars: noActionChars,
	};
}

function outputSummary(observed: CandidateObservationSet) {
	const preAdopted = new Set(observed.attributions.filter(item => item.pre_refinement).map(item => callKey(item.producer)));
	const productive = new Set(observed.attributions.filter(item => item.productive).map(item => callKey(item.producer)));
	const chars = observed.producers.reduce((sum, call) => sum + call.output_chars, 0);
	const noActionChars = observed.producers.filter(call => !preAdopted.has(callKey(call))).reduce((sum, call) => sum + call.output_chars, 0);
	return {
		chars, noActionChars, preAdopted: preAdopted.size, productive: productive.size,
		summary: {
			productive_adopted_lists_per_1000_chars: ratio(productive.size * 1000, chars),
			no_action_output_share: ratio(noActionChars, chars),
		},
	};
}
