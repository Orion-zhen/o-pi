import type { CallRecord, Candidate, Resource } from "../../types.ts";
import { resourceKey, sameBatch, withinMillis, type RunCalls } from "../shared.ts";
import { markReadThenMutationProductive } from "./productive-attributions.ts";

const CALL_WINDOW = 10;
const TIME_WINDOW_MS = 5 * 60_000;
const SEARCH_TOOLS = new Set(["find", "grep", "websearch"]);
const CONSUMER_TOOLS = new Set(["read", "edit", "write", "webfetch"]);
const MUTATION_TOOLS = new Set(["edit", "write"]);
const PRIOR_ACCESS_TOOLS = new Set(["read", "edit", "write"]);

export function isSearch(call: CallRecord): boolean {
	return SEARCH_TOOLS.has(call.tool);
}

export type CandidateLevel = "file" | "region";

interface NormalizedCandidate extends Candidate {
	file_key: string;
	fact_key: string;
	novel: boolean;
}

interface CandidateActions {
	producer: CallRecord;
	immediate: boolean;
	pre_refinement: boolean;
	productive: boolean;
	inspection: boolean;
	mutation: boolean;
}

export interface CandidateObservation extends CandidateActions {
	candidate: NormalizedCandidate;
	consumer?: CallRecord;
}

interface CandidateFact {
	candidate: NormalizedCandidate;
	file: CandidateObservation & { hasRegions: boolean };
	region?: CandidateObservation;
}

export interface CandidateAttribution extends CandidateActions {
	file: CandidateObservation;
	region?: CandidateObservation;
	consumer: CallRecord;
	broad: boolean;
	region_unknown: boolean;
}

interface ProducerObservation {
	producer: CallRecord;
	chain_index: number;
	facts: CandidateFact[];
	files: CandidateObservation[];
	regions: CandidateObservation[];
	next_search_index: number | undefined;
	first_consumer_index: number | undefined;
}

export interface CandidateObservationSet {
	producers: CallRecord[];
	producer_observations: ProducerObservation[];
	attributions: CandidateAttribution[];
	observations: CandidateObservation[];
}

function observationSet(producers: ProducerObservation[], attributions: CandidateAttribution[]): CandidateObservationSet {
	return {
		producers: producers.map(item => item.producer), producer_observations: producers, attributions,
		observations: producers.flatMap(item => item.files),
	};
}

export function filterObservations(set: CandidateObservationSet, accepts: (producer: CallRecord) => boolean) {
	return observationSet(set.producer_observations.filter(item => accepts(item.producer)), set.attributions.filter(item => accepts(item.producer)));
}

export function collectCandidateObservations(runs: readonly RunCalls[], mode: "live" | "offline"): CandidateObservationSet {
	const producers: ProducerObservation[] = [];
	const attributions: CandidateAttribution[] = [];
	for (const { calls: chain, cwd } of runs) {
		const items = buildProducers(chain, cwd, mode === "offline");
		producers.push(...items);
		attributions.push(...attributeConsumers(chain, items, cwd));
	}
	return observationSet(producers, attributions);
}

function buildProducers(calls: readonly CallRecord[], cwd: string, detailed: boolean): ProducerObservation[] {
	const result: ProducerObservation[] = [];
	const priorFiles = new Set<string>();
	const searches = nextOutsideBatch(calls, isSearch);
	const consumers = nextOutsideBatch(calls, isConsumer);
	for (const [index, producer] of calls.entries()) {
		if (producer.candidates?.length) result.push({
			producer, chain_index: index, next_search_index: searches[index], first_consumer_index: consumers[index],
			...normalizeCandidates(producer, producer.candidates, cwd, priorFiles, detailed),
		});
		if (detailed && producer.status === "success" && PRIOR_ACCESS_TOOLS.has(producer.tool)) {
			for (const target of producer.targets ?? []) priorFiles.add(resourceKey(target, cwd));
		}
	}
	return result;
}

function observation(producer: CallRecord, candidate: NormalizedCandidate): CandidateObservation {
	return { producer, candidate, immediate: false, pre_refinement: false, productive: false, inspection: false, mutation: false };
}

function mergeSources(candidate: Candidate, sources: string[]): void {
	candidate.sources = [...new Set([...candidate.sources, ...sources])].sort();
}

function normalizeCandidates(producer: CallRecord, candidates: Candidate[], cwd: string, priorFiles: ReadonlySet<string>, detailed: boolean) {
	const files = new Map<string, CandidateFact["file"]>();
	const facts = new Map<string, CandidateFact>();
	// 排名最靠前的候选决定分组及排序事实。重复曝光只合并来源。
	for (const item of [...candidates].sort((a, b) => a.rank - b.rank)) {
		const fileKey = resourceKey(item, cwd);
		const factKey = `${fileKey}\0${item.start_line ?? ""}\0${item.end_line ?? ""}`;
		const novel = detailed && !priorFiles.has(fileKey);
		let file = files.get(fileKey);
		if (!file) {
			const { start_line, end_line, ...base } = item;
			file = { ...observation(producer, { ...base, kind: item.kind === "url" ? "url" : "file",
				file_key: fileKey, fact_key: fileKey, novel, sources: [] }), hasRegions: false };
			files.set(fileKey, file);
		}
		mergeSources(file.candidate, item.sources);
		const existing = facts.get(factKey);
		if (existing) {
			if (detailed) mergeSources(existing.candidate, item.sources);
			continue;
		}
		// 实时归因也要比较行范围，但只有离线报告统计区域曝光和采用。
		const candidate = { ...item, file_key: fileKey, fact_key: factKey, novel };
		const fact: CandidateFact = { candidate, file };
		if (detailed && hasRange(item)) {
			candidate.sources = [...new Set(item.sources)].sort();
			fact.region = observation(producer, candidate);
			file.hasRegions = true;
		}
		facts.set(factKey, fact);
	}
	const byRank = (a: { candidate: NormalizedCandidate }, b: { candidate: NormalizedCandidate }) =>
		a.candidate.rank - b.candidate.rank || a.candidate.fact_key.localeCompare(b.candidate.fact_key, "en");
	const ordered = [...facts.values()].sort(byRank);
	return { files: [...files.values()].sort(byRank), facts: ordered, regions: detailed ? ordered.flatMap(fact => fact.region ?? []) : [] };
}

interface Exposure { producer: ProducerObservation; fact: CandidateFact }
interface AttributionMatch extends Exposure {
	target: Resource;
	windows: Pick<CandidateAttribution, "immediate" | "pre_refinement" | "broad">;
	intersects: boolean;
}

function attributeConsumers(calls: readonly CallRecord[], producers: readonly ProducerObservation[], cwd: string): CandidateAttribution[] {
	const result: CandidateAttribution[] = [];
	const byFile = new Map<string, Set<Exposure>>();
	const expires = new Map<number, Exposure[]>();
	const starts = new Map<number, Exposure[]>();
	for (const producer of producers) {
		const items = producer.facts.map(fact => ({ producer, fact }));
		starts.set(producer.chain_index + 1, items);
		const end = Math.max(producer.next_search_index ?? calls.length,
			(producer.first_consumer_index ?? -1) + 1, producer.chain_index + CALL_WINDOW + 1);
		const bucket = expires.get(end) ?? [];
		bucket.push(...items);
		expires.set(end, bucket);
	}
	for (const [index, consumer] of calls.entries()) {
		for (const item of expires.get(index) ?? []) {
			const key = item.fact.candidate.file_key;
			const bucket = byFile.get(key);
			bucket?.delete(item);
			if (bucket?.size === 0) byFile.delete(key);
		}
		for (const item of starts.get(index) ?? []) {
			const key = item.fact.candidate.file_key;
			const bucket = byFile.get(key) ?? new Set<Exposure>();
			bucket.add(item);
			byFile.set(key, bucket);
		}
		if (!isConsumer(consumer)) continue;
		let selected: AttributionMatch | undefined;
		for (const target of consumer.targets) {
			for (const { producer, fact } of byFile.get(resourceKey(target, cwd)) ?? []) {
				if (sameBatch(producer.producer, consumer)) continue;
				const windows = {
					immediate: producer.first_consumer_index === index,
					pre_refinement: producer.next_search_index === undefined || index < producer.next_search_index,
					broad: index - producer.chain_index <= CALL_WINDOW && withinMillis(producer.producer, consumer, TIME_WINDOW_MS),
				};
				if (!windows.immediate && !windows.pre_refinement && !windows.broad) continue;
				const match = { producer, fact, target, windows, intersects: rangesIntersect(fact.candidate, target) };
				if (!selected || compareMatches(match, selected) < 0) selected = match;
			}
		}
		if (!selected) continue;
		const { file, region } = selected.fact;
		const mutation = MUTATION_TOOLS.has(consumer.tool);
		result.push({
			producer: selected.producer.producer, file, consumer, ...selected.windows,
			inspection: !mutation, mutation, productive: mutation,
			...(selected.intersects && region && { region }), region_unknown: !hasRange(selected.target) && file.hasRegions,
		});
	}
	markReadThenMutationProductive(calls, result, cwd);
	for (const item of result) {
		updateObservation(item.file, item);
		item.file.productive ||= item.productive;
		item.file.mutation ||= item.mutation;
		if (item.region) updateObservation(item.region, item);
	}
	return result;
}

function updateObservation(value: CandidateObservation, item: CandidateAttribution): void {
	if (item.broad) value.consumer ??= item.consumer;
	value.immediate ||= item.immediate;
	value.pre_refinement ||= item.pre_refinement;
	value.inspection ||= item.inspection;
}

function compareMatches(left: AttributionMatch, right: AttributionMatch): number {
	const a = left.fact.candidate, b = right.fact.candidate;
	return Number(right.intersects) - Number(left.intersects)
		|| right.producer.producer.call_index - left.producer.producer.call_index
		|| a.rank - b.rank || rangeSize(a) - rangeSize(b) || a.fact_key.localeCompare(b.fact_key, "en")
		|| left.producer.chain_index - right.producer.chain_index;
}

/** 反向扫描只保留最近两个不同批次，避免逐个搜索后缀。 */
function nextOutsideBatch(calls: readonly CallRecord[], accepts: (call: CallRecord) => boolean): Array<number | undefined> {
	let first: { call: CallRecord; index: number } | undefined;
	let second: typeof first;
	return calls.reduceRight<Array<number | undefined>>((result, call, index) => {
		result[index] = first !== undefined && sameBatch(call, first.call) ? second?.index : first?.index;
		if (accepts(call)) {
			if (first !== undefined && !sameBatch(call, first.call)) second = first;
			first = { call, index };
		}
		return result;
	}, new Array<number | undefined>(calls.length));
}

function isConsumer(call: CallRecord): call is CallRecord & { targets: Resource[] } {
	return call.status === "success" && CONSUMER_TOOLS.has(call.tool) && !!call.targets?.length;
}

function hasRange(resource: Resource): boolean {
	return resource.start_line !== undefined || resource.end_line !== undefined;
}

function rangesIntersect(left: Resource, right: Resource): boolean {
	return hasRange(left) && hasRange(right) && (left.start_line ?? 1) <= (right.end_line ?? Infinity)
		&& (right.start_line ?? 1) <= (left.end_line ?? Infinity);
}

function rangeSize(resource: Resource): number {
	return hasRange(resource) ? (resource.end_line ?? Number.MAX_SAFE_INTEGER) - (resource.start_line ?? 1) : Infinity;
}
