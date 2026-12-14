import { hasStructuralRange } from "../../../../workspace/code-index/units/structure.ts";
import { codeRegionMetadata } from "../analysis/unit-metadata.ts";
import { compareCodeUnitNesting } from "../../../../workspace/code-index/units/declarations.ts";
import { createTextTokenMatcher } from "../../../../workspace/code-index/source/text.ts";
import { compactDisplayLine, firstTermFocus } from "../output/display.ts";
import {
	createSemanticCodeRegion,
	type LexicalTextAnchor,
	type RankedRegion,
	type SemanticMainRegion,
} from "../candidates.ts";
import type { FileToolLimits } from "../../limits.ts";
import type { QueryPlan } from "../query-plan.ts";
import { rankCodeRegions } from "./score.ts";
import type { GrepFileAnalysis } from "../analysis/symbol-analysis.ts";
import { relatedRegions, verifiedRegions } from "../analysis/regionizer.ts";
import type { GrepCodeUnit } from "../analysis/syntax.ts";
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
	files: readonly GrepFileAnalysis[],
	limits: Pick<FileToolLimits, "grep_related_result_limit" | "grep_regional_display_limit">,
): { regions: RankedRegion[]; droppedRelated: number } {
	if (scan.totalHits > 0) {
		const regions = new Map(verifiedRegions(scan.hits, files).map(region => [region.id, region]));
		return { regions: rankCodeRegions(plan, [...regions.values()]), droppedRelated: 0 };
	}
	const byId = new Map(relatedRegions(files).map(region => [region.id, region]));
	mergeEntries(byId, lexicalCandidates(plan, scan.anchors, files, limits.grep_regional_display_limit));
	const ranked = rankCodeRegions(plan, [...byId.values()]);
	const regions = ranked.slice(0, limits.grep_related_result_limit);
	return { regions, droppedRelated: ranked.length - regions.length };
}

function lexicalCandidates(
	plan: QueryPlan,
	anchors: readonly LexicalTextAnchor[],
	files: readonly GrepFileAnalysis[],
	displayLimit: number,
): LocalEntry[] {
	if (plan.queryTerms.length === 0) return lexicalAnchorCandidates(anchors, plan);
	const paths = new Set(anchors.map(anchor => anchor.path));
	const units = files.filter(file => paths.has(file.analysis.path)).flatMap(file => file.analysis.units).filter(hasStructuralRange);
	const grouped = groupLexicalAnchors(anchors, units);
	return [
		...anchoredUnitCandidates(grouped, units, plan.queryTerms, displayLimit),
		...lexicalAnchorCandidates(grouped.get(undefined) ?? [], plan),
	];
}

function anchoredUnitCandidates(
	anchorsByUnit: ReadonlyMap<string | undefined, readonly LexicalTextAnchor[]>,
	units: readonly GrepCodeUnit[],
	queryTerms: readonly string[],
	displayLimit: number,
): LocalEntry[] {
	const result: LocalEntry[] = [];
	const unitsById = new Map(units.map((unit) => [unit.id, unit]));
	const matchTerms = createTextTokenMatcher(queryTerms);
	for (const item of unitsById.values()) {
		const anchors = anchorsByUnit.get(item.id);
		if (!anchors) continue;
		const anchorTerms = new Set(anchors.flatMap(anchor => anchor.matchedTerms));
		const declarationTerms = new Set(matchTerms(item.signature ?? ""));
		const structureTerms = new Set([
			...declarationTerms,
			...matchTerms([item.name, item.qualifiedName].filter((value): value is string => value !== undefined).join(" ")),
		]);
		const matchedTerms = queryTerms.filter((term) => anchorTerms.has(term) || structureTerms.has(term));
		if (!passesCoverage(matchedTerms.length, queryTerms.length)) continue;
		const highCoverage = queryTerms.length > 1 || anchors.some(anchor => anchor.phrase);
		const displayLines = anchors
			.filter((anchor) => !anchor.matchedTerms.every(term => declarationTerms.has(term)))
			.sort(compareAnchors)
			.slice(0, displayLimit)
			.map(anchor => anchorDisplayLine(anchor, anchor.matchedTerms));
		const quality = matchedTerms.length * 1_000
			+ anchors.reduce((score, anchor) => score + anchor.matchedTerms.length * 100 + (anchor.phrase ? 250 : 0), 0)
			- Math.max(0, item.endLine - item.startLine);
		result.push({
			quality,
			region: createSemanticCodeRegion({
				...codeRegionMetadata(item, unitsById),
				symbolRole: "definition",
				signals: [highCoverage ? "lexical_high_coverage" : "lexical"],
				displayLines,
			}),
		});
	}
	return result;
}

/** 按最小包围单元分组，未归属的行单独作为文本候选。 */
function groupLexicalAnchors(anchors: readonly LexicalTextAnchor[], units: readonly GrepCodeUnit[]) {
	const unitsByPath = Map.groupBy(units, unit => unit.path);
	for (const grouped of unitsByPath.values()) grouped.sort(compareCodeUnitNesting);
	return Map.groupBy(anchors, ({ path, line }) =>
		unitsByPath.get(path)?.find(unit => unit.startLine <= line && line <= unit.endLine)?.id);
}

function lexicalAnchorCandidates(
	anchors: readonly LexicalTextAnchor[],
	{ queryTerms, targetQuery }: QueryPlan,
): LocalEntry[] {
	const result: LocalEntry[] = [];
	for (const anchor of anchors) {
		if (!passesCoverage(anchor.matchedTerms.length, queryTerms.length) && !anchor.phrase) continue;
		const highCoverage = anchor.phrase || queryTerms.length > 1;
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
				displayLines: [anchorDisplayLine(anchor, anchor.matchedTerms.length ? anchor.matchedTerms : [targetQuery])],
			}),
		});
	}
	return result;
}

/** 每个区域至多一组词法证据。若同时命中 LSP 符号，保留其导航并按源码顺序展示证据行。 */
function mergeEntries(regions: Map<string, SemanticMainRegion>, entries: LocalEntry[]): void {
	let rank = 0;
	let previousQuality: number | undefined;
	for (const { quality, region } of entries.sort((a, b) => b.quality - a.quality)) {
		if (quality !== previousQuality) rank++;
		previousQuality = quality;
		const evidence = { source: "text-lexical", rank } as const;
		const related = regions.get(region.id);
		// 两个文件可能映射到同一展示路径，重复文本行只保留得分最高的一条。
		if (related?.evidence) continue;
		if (!related) {
			regions.set(region.id, { ...region, evidence });
			continue;
		}
		regions.set(region.id, {
			...related,
			signals: [...related.signals, ...region.signals],
			evidence,
			displayLines: region.displayLines.toSorted((a, b) => a.line - b.line),
		});
	}
}

function passesCoverage(matched: number, total: number): boolean {
	if (total === 0) return false;
	if (total === 1) return matched === 1;
	return matched >= Math.max(2, Math.ceil(total * 0.6));
}

function anchorDisplayLine(anchor: LexicalTextAnchor, terms: readonly string[]): GrepDisplayLine {
	const focus = firstTermFocus(anchor.lineText, terms);
	return { line: anchor.line, text: compactDisplayLine(anchor.lineText, focus.start, focus.end), type: "evidence" };
}

function compareAnchors(left: LexicalTextAnchor, right: LexicalTextAnchor): number {
	return Number(right.phrase) - Number(left.phrase)
		|| right.matchedTerms.length - left.matchedTerms.length
		|| left.line - right.line;
}
