import { enclosingCodeUnits } from "../../../../workspace/code-index/units/enclosing.ts";
import { hasStructuralRange } from "../../../../workspace/code-index/units/structure.ts";
import {
	createSemanticCodeRegion,
	createVerifiedCodeRegion,
	type CodeRegion,
	type SemanticMainRegion,
	type RegionEvidence,
	type TextHit,
	type VerifiedCodeRegion,
} from "../candidates.ts";
import type { GrepFileAnalysis } from "./symbol-analysis.ts";
import type { GrepCodeUnit } from "./syntax.ts";
import { codeRegionMetadata } from "./unit-metadata.ts";

/** 将已接纳的代码单元映射为区域，未归属的正文命中保留为文本。 */
export function verifiedRegions(hits: readonly TextHit[], files: readonly GrepFileAnalysis[]): VerifiedCodeRegion[] {
	const hitsByPath = Map.groupBy(hits, hit => hit.path);
	const regions: VerifiedCodeRegion[] = [];
	for (const { analysis } of files) {
		const fileHits = hitsByPath.get(analysis.path);
		if (fileHits === undefined) continue;
		const units = new Map(analysis.units.map(unit => [unit.id, unit]));
		regions.push(...parsedRegions(fileHits, units));
		hitsByPath.delete(analysis.path);
	}
	for (const fileHits of hitsByPath.values()) {
		for (const hit of fileHits) regions.push(textRegion(hit));
	}
	return regions.sort(compareRegions);
}

export function relatedRegions(files: readonly GrepFileAnalysis[]): SemanticMainRegion[] {
	const regions: SemanticMainRegion[] = [];
	for (const { analysis, selectedIds } of files) {
		if (!selectedIds.length) continue;
		const units = new Map(analysis.units.map(unit => [unit.id, unit]));
		for (const unit of analysis.units) {
			if (!selectedIds.includes(unit.id)) continue;
			regions.push(createSemanticCodeRegion({
				...codeRegionMetadata(unit, units),
				symbolRole: "definition",
				...(unit.navigation === undefined ? {} : { navigation: unit.navigation }),
				signals: ["related_symbol"],
			}));
		}
	}
	return regions.sort(compareRegions);
}

function compareRegions(left: CodeRegion, right: CodeRegion): number {
	return compareString(left.path, right.path) || left.startLine - right.startLine
		|| left.endLine - right.endLine || compareString(left.id, right.id);
}

function parsedRegions(
	hits: readonly TextHit[],
	units: ReadonlyMap<string, GrepCodeUnit>,
): VerifiedCodeRegion[] {
	const enclosing = enclosingCodeUnits([...units.values()].filter(hasStructuralRange),
		hits.map((hit) => ({ startByte: hit.byteStart, endByte: hit.byteEnd })));
	const regions: VerifiedCodeRegion[] = [];
	const grouped = new Map<string, { readonly unit: GrepCodeUnit; readonly hits: [TextHit, ...TextHit[]] }>();
	for (const [index, hit] of hits.entries()) {
		const unit = enclosing[index];
		if (unit === undefined) {
			regions.push(textRegion(hit));
			continue;
		}
		const existing = grouped.get(unit.id);
		if (existing === undefined) grouped.set(unit.id, { unit, hits: [hit] });
		else existing.hits.push(hit);
	}
	for (const { unit, hits } of grouped.values()) {
		const metadata = codeRegionMetadata(unit, units);
		const end = metadata.declarationEndByte;
		regions.push(createVerifiedCodeRegion({
			...metadata,
			symbolRole: end !== undefined && hits.some(hit => hit.byteStart < end) ? "definition" : "enclosing",
			...(unit.navigation === undefined ? {} : { navigation: unit.navigation }),
			signals: ["verified_enclosing_region"],
			evidence: textEvidence(hits[0].matchMode),
		}, hits));
	}
	return regions;
}

function textRegion(hit: TextHit): VerifiedCodeRegion {
	return createVerifiedCodeRegion({
		id: `${hit.path}:${hit.line}:${hit.byteStart}:${hit.byteEnd}`,
		path: hit.path,
		startLine: hit.line,
		endLine: hit.line,
		startByte: hit.byteStart,
		endByte: hit.byteEnd,
		kind: "text",
		signals: ["verified_text_line"],
		evidence: textEvidence(hit.matchMode),
	}, [hit]);
}

function textEvidence(matchMode: TextHit["matchMode"]): RegionEvidence {
	return { source: matchMode === "literal" ? "text-literal" : "text-regex", rank: 1 };
}

function compareString(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}
