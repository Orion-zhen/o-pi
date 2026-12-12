import { hasStructuralRange } from "../../../../workspace/code-index/units/structure.ts";
import { codeRegionMetadata } from "../analysis/unit-metadata.ts";
import { compareCodeUnitNesting } from "../../../../workspace/code-index/units/declarations.ts";
import { createTextTokenMatcher, tokenizeText } from "../../../../workspace/code-index/source/text.ts";
import { compactDisplayLine, firstTermFocus } from "../output/display.ts";
import {
	createSemanticCodeRegion,
	type CandidateSignal,
	type CodeRegion,
	type LexicalTextAnchor,
	type RankedRegion,
	type RegionEvidence,
	type SemanticMainRegion,
} from "../candidates.ts";
import type { FileToolLimits } from "../../limits.ts";
import type { QueryPlan } from "../query-plan.ts";
import { rankCodeRegions } from "./score.ts";
import { relatedRegions, verifiedRegions, type SemanticRegionizedFile } from "../analysis/regionizer.ts";
import type { GrepCodeUnit, ParsedGrepDocument } from "../analysis/syntax.ts";
import type { TextScanResult } from "../scan/text-scanner.ts";
import type { GrepDisplayLine } from "../types.ts";

interface LocalEntry {
	readonly quality: number;
	readonly region: SemanticMainRegion;
}

/** 正文命中优先；仅在整次零命中时将词法 anchor 转成明确标记的 related 候选。 */
export function buildRankedRegions(
	plan: QueryPlan,
	scan: TextScanResult,
	files: readonly ParsedGrepDocument[],
	semantic: readonly SemanticRegionizedFile[],
	limits: Pick<FileToolLimits, "grep_related_result_limit" | "grep_regional_display_limit">,
): { regions: RankedRegion[]; droppedRelated: number } {
	if (scan.totalHits > 0) {
		const regions = new Map(verifiedRegions(scan.hits, files).map(region => [region.id, region]));
		return { regions: rankCodeRegions(plan, [...regions.values()]), droppedRelated: 0 };
	}
	const relatedIds = new Set(semantic.flatMap(file => file.selectedIds));
	const byId = new Map(relatedRegions(files, relatedIds).map(region => [region.id, region]));
	const units = files.flatMap((file) => file.analysis.units).filter(hasStructuralRange);
	const queryTerms = uniqueTerms(plan.targetTerms.length > 0 ? plan.targetTerms : [plan.query]);
	const groupedAnchors = groupLexicalAnchors(scan.fileEvidence, units);
	const entries = [
		...anchoredUnitCandidates(groupedAnchors.byUnit, units, queryTerms, limits.grep_regional_display_limit),
		...lexicalAnchorCandidates(groupedAnchors.outside, queryTerms),
	];
	mergeEntries(byId, entries);
	const ranked = rankCodeRegions(plan, [...byId.values()]);
	const regions = ranked.slice(0, limits.grep_related_result_limit);
	return { regions, droppedRelated: ranked.length - regions.length };
}

function anchoredUnitCandidates(
	anchorsByUnit: ReadonlyMap<string, readonly LexicalTextAnchor[]>,
	units: readonly GrepCodeUnit[],
	queryTerms: readonly string[],
	displayLimit: number,
): LocalEntry[] {
	const result: LocalEntry[] = [];
	const unitsById = new Map(units.map((unit) => [unit.id, unit]));
	const matchTerms = createTextTokenMatcher(queryTerms);
	for (const item of units) {
		const anchors = anchorsByUnit.get(item.id);
		if (anchors === undefined || anchors.length === 0) continue;
		const anchorTerms = new Set(anchors.flatMap((anchor) => anchor.matchedTerms.map(normalizeTerm)));
		const declarationTerms = new Set(matchTerms(item.signature ?? ""));
		const structureTerms = new Set([
			...declarationTerms,
			...matchTerms([item.name, item.qualifiedName].filter((value): value is string => value !== undefined).join(" ")),
		]);
		const matchedTerms = queryTerms.filter((term) => anchorTerms.has(term) || structureTerms.has(term));
		if (!passesCoverage(matchedTerms.length, queryTerms.length)) continue;
		const highCoverage = anchors.some((anchor) => anchor.phrase)
			|| (queryTerms.length > 1 && matchedTerms.length / queryTerms.length >= 0.6);
		const displayLines = anchors
			.filter((anchor) => !anchor.matchedTerms.every((term) => declarationTerms.has(normalizeTerm(term))))
			.sort(compareAnchors)
			.slice(0, displayLimit)
			.map(anchorDisplayLine);
		const quality = matchedTerms.length * 1_000
			+ anchors.reduce((score, anchor) => score + anchor.matchedTerms.length * 100 + (anchor.phrase ? 250 : 0), 0)
			- Math.max(0, item.endLine - item.startLine);
		result.push(localEntry(
			item,
			unitsById,
			quality,
			[highCoverage ? "lexical_high_coverage" : "lexical"],
			displayLines,
		));
	}
	return result;
}

function groupLexicalAnchors(
	evidence: readonly { readonly path: string; readonly anchors: readonly LexicalTextAnchor[] }[],
	units: readonly GrepCodeUnit[],
): { readonly byUnit: ReadonlyMap<string, readonly LexicalTextAnchor[]>; readonly outside: readonly LexicalTextAnchor[] } {
	const unitsByPath = new Map<string, GrepCodeUnit[]>();
	for (const item of units) {
		const grouped = unitsByPath.get(item.path);
		if (grouped === undefined) unitsByPath.set(item.path, [item]);
		else grouped.push(item);
	}
	for (const grouped of unitsByPath.values()) {
		grouped.sort(compareCodeUnitNesting);
	}
	const byUnit = new Map<string, LexicalTextAnchor[]>();
	const outside: LexicalTextAnchor[] = [];
	for (const file of evidence) {
		for (const anchor of file.anchors) {
			const enclosing = smallestEnclosingUnit(unitsByPath.get(file.path) ?? [], anchor);
			if (enclosing === undefined) {
				outside.push(anchor);
				continue;
			}
			const grouped = byUnit.get(enclosing.id);
			if (grouped === undefined) byUnit.set(enclosing.id, [anchor]);
			else grouped.push(anchor);
		}
	}
	return { byUnit, outside };
}

function smallestEnclosingUnit(units: readonly GrepCodeUnit[], anchor: LexicalTextAnchor): GrepCodeUnit | undefined {
	return units.find((item) => item.startLine <= anchor.line && anchor.line <= item.endLine);
}

function lexicalAnchorCandidates(
	anchors: readonly LexicalTextAnchor[],
	queryTerms: readonly string[],
): LocalEntry[] {
	const result: LocalEntry[] = [];
	for (const anchor of anchors) {
		if (!passesCoverage(anchor.matchedTerms.length, queryTerms.length) && !anchor.phrase) continue;
		const highCoverage = anchor.phrase || (queryTerms.length > 1 && anchor.matchedTerms.length / queryTerms.length >= 0.6);
		const id = `${anchor.path}:${anchor.line}:${anchor.byteStart}:${anchor.byteEnd}:lexical`;
		result.push({
			quality: anchor.matchedTerms.length * 100 + (anchor.phrase ? 100 : 0),
			region: createSemanticCodeRegion({
				id,
				path: anchor.path,
				startLine: anchor.line,
				endLine: anchor.line,
				startByte: anchor.byteStart,
				endByte: anchor.byteEnd,
				kind: "text",
				signals: [highCoverage ? "lexical_high_coverage" : "lexical"],
				displayLines: [anchorDisplayLine(anchor)],
			}),
		});
	}
	return result;
}

function localEntry(
	item: GrepCodeUnit,
	units: ReadonlyMap<string, GrepCodeUnit>,
	quality: number,
	signals: readonly [CandidateSignal, ...CandidateSignal[]],
	displayLines: readonly GrepDisplayLine[] = [],
): LocalEntry {
	return {
		quality,
		region: createSemanticCodeRegion({
			id: item.id,
			path: item.path,
			startLine: item.startLine,
			endLine: item.endLine,
			startByte: item.startByte,
			endByte: item.endByte,
			kind: item.kind,
			...codeRegionMetadata(item, units),
			symbolRole: "definition",
			signals,
			displayLines,
		}),
	};
}

function mergeEntries(
	regions: Map<string, SemanticMainRegion>,
	entries: readonly LocalEntry[],
): void {
	const sorted = [...entries].sort((left, right) =>
		right.quality - left.quality || compareLocalEntriesStable(left, right));
	let rank = 0;
	let previousQuality: number | undefined;
	for (const entry of sorted) {
		if (previousQuality === undefined || entry.quality !== previousQuality) rank += 1;
		addRegion(regions, withEvidence(entry, rank));
		previousQuality = entry.quality;
	}
}

function addRegion(
	regions: Map<string, SemanticMainRegion>,
	incoming: SemanticMainRegion,
): void {
	const existing = regions.get(incoming.id);
	if (existing === undefined) {
		regions.set(incoming.id, incoming);
		return;
	}
	const signals = unique<CandidateSignal>([...existing.signals, ...incoming.signals]);
	const evidence = mergeEvidence(existing.evidence, incoming.evidence);
	const displayLines = mergeDisplayLines(existing.displayLines, incoming.displayLines);
	const symbolRole = existing.symbolRole ?? incoming.symbolRole;
	const authority = strongerAuthority(existing.authority, incoming.authority);
	regions.set(existing.id, {
		...existing,
		...(symbolRole === undefined ? {} : { symbolRole }),
		...(authority === undefined ? {} : { authority }),
		signals,
		...(evidence === undefined ? {} : { evidence }),
		displayLines,
	});
}

function withEvidence(entry: LocalEntry, rank: number): SemanticMainRegion {
	const evidence = { source: "text-lexical", rank } as const;
	return { ...entry.region, evidence };
}

function mergeEvidence(left: RegionEvidence | undefined, right: RegionEvidence | undefined): RegionEvidence | undefined {
	if (left === undefined) return right;
	if (right === undefined) return left;
	return left.rank <= right.rank ? left : right;
}

function mergeDisplayLines(left: readonly GrepDisplayLine[], right: readonly GrepDisplayLine[]): GrepDisplayLine[] {
	const result = new Map<number, GrepDisplayLine>();
	for (const line of [...left, ...right]) if (!result.has(line.line)) result.set(line.line, line);
	return [...result.values()].sort((leftLine, rightLine) => leftLine.line - rightLine.line);
}

function passesCoverage(matched: number, total: number): boolean {
	if (total === 0) return false;
	if (total === 1) return matched === 1;
	return matched >= Math.max(2, Math.ceil(total * 0.6));
}

function anchorDisplayLine(anchor: LexicalTextAnchor): GrepDisplayLine {
	const focus = firstTermFocus(anchor.lineText, anchor.matchedTerms);
	return { line: anchor.line, text: compactDisplayLine(anchor.lineText, focus.start, focus.end), type: "evidence" };
}

function compareAnchors(left: LexicalTextAnchor, right: LexicalTextAnchor): number {
	return Number(right.phrase) - Number(left.phrase)
		|| right.matchedTerms.length - left.matchedTerms.length
		|| left.line - right.line;
}

function compareLocalEntriesStable(left: LocalEntry, right: LocalEntry): number {
	return compareString(left.region.path, right.region.path)
		|| left.region.startLine - right.region.startLine
		|| compareString(left.region.id, right.region.id);
}

function uniqueTerms(values: readonly string[]): string[] {
	return [...new Set(values.flatMap((value) => [...tokenizeText(value).keys()]))];
}

function normalizeTerm(value: string): string {
	return value.toLocaleLowerCase();
}

function unique<T>(values: readonly [T, ...T[]]): [T, ...T[]] {
	return [values[0], ...new Set(values.slice(1).filter((value) => value !== values[0]))];
}

function strongerAuthority(
	left: CodeRegion["authority"],
	right: CodeRegion["authority"],
): CodeRegion["authority"] {
	const priority = { called: 0, referenced: 1, defined: 2 } as const;
	if (left === undefined) return right;
	if (right === undefined) return left;
	return priority[left] <= priority[right] ? left : right;
}

function compareString(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}
