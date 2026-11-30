import { enclosingCodeUnits } from "../../code-index/enclosing-units.ts";
import { hasStructuralRange } from "../../code-index/structure.ts";
import type { CodeDocument, IndexedCodeUnit } from "../../code-index/types.ts";
import { fail, type ToolOutcome } from "../shared/result.ts";
import {
	createSemanticCodeRegion,
	createVerifiedCodeRegion,
	type CodeRegion,
	type SemanticMainRegion,
	type RegionEvidence,
	type TextHit,
	type VerifiedCodeRegion,
} from "./candidates.ts";
import type { GrepDocuments } from "./documents.ts";
import type { ParsedGrepDocument } from "./syntax.ts";
import type { ScannedCodeFile } from "./text-scanner.ts";
import { AbortGrepParse } from "./parser-pool.ts";
import { codeRegionMetadata } from "./unit-metadata.ts";

export interface SemanticRegionizedFile extends ParsedGrepDocument {
	readonly selectedIds: readonly string[];
}

export async function completeAnalysis(
	documents: GrepDocuments,
	syntaxFiles: readonly ScannedCodeFile[],
	semantic: readonly SemanticRegionizedFile[],
	signal: AbortSignal,
): Promise<ToolOutcome<{ files: ParsedGrepDocument[]; astSkippedOversizedFiles: number }>> {
	if (signal.aborted) return aborted();
	const combined = new Map<string, ParsedGrepDocument>(semantic.map(file => [file.document.path, file]));
	const prepared: CodeDocument[] = [];
	let astSkippedOversizedFiles = 0;
	for (const file of syntaxFiles) {
		if (file.size > documents.maxFileBytes) astSkippedOversizedFiles++;
		else if (file.document !== undefined) prepared.push(file.document);
	}
	try {
		for (const { document, analysis } of await documents.analyze(prepared)) {
			if (analysis.status === "parsed") combined.set(document.path, { document, analysis });
		}
	} catch (error) {
		if (signal.aborted || error instanceof AbortGrepParse) return aborted();
		throw error;
	}
	if (signal.aborted) return aborted();
	const files = [...combined.values()].sort((left, right) => compareString(left.document.path, right.document.path));
	return { files, astSkippedOversizedFiles };
}

/** 将已接纳的代码单元映射为区域，未归属的正文命中保留为文本。 */
export function verifiedRegions(hits: readonly TextHit[], files: readonly ParsedGrepDocument[]): VerifiedCodeRegion[] {
	const hitsByPath = groupHits(hits);
	const regions: VerifiedCodeRegion[] = [];
	for (const { document, analysis } of files) {
		const fileHits = hitsByPath.get(document.path);
		if (fileHits === undefined) continue;
		const units = new Map(analysis.units.map(unit => [unit.id, unit]));
		regions.push(...parsedRegions(document.path, fileHits, units));
		hitsByPath.delete(document.path);
	}
	for (const fileHits of hitsByPath.values()) {
		for (const hit of fileHits) regions.push(textRegion(hit));
	}
	return regions.sort(compareRegions);
}

export function relatedRegions(files: readonly ParsedGrepDocument[], relatedIds: ReadonlySet<string>): SemanticMainRegion[] {
	if (relatedIds.size === 0) return [];
	const regions: SemanticMainRegion[] = [];
	for (const file of files) {
		const units = new Map(file.analysis.units.map(unit => [unit.id, unit]));
		for (const unit of file.analysis.units) {
			if (!relatedIds.has(unit.id)) continue;
			regions.push(createSemanticCodeRegion({
				id: unit.id,
				path: unit.path,
				startLine: unit.startLine,
				endLine: unit.endLine,
				startByte: unit.startByte,
				endByte: unit.endByte,
				kind: unit.kind,
				...codeRegionMetadata(unit, units),
				symbolRole: "definition",
				authority: unit.authority,
				...(unit.navigation === undefined ? {} : { navigation: unit.navigation }),
				...(unit.relationStatus === undefined ? {} : { relationStatus: unit.relationStatus }),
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

function groupHits(hits: readonly TextHit[]): Map<string, [TextHit, ...TextHit[]]> {
	const hitsByPath = new Map<string, [TextHit, ...TextHit[]]>();
	for (const hit of hits) {
		const grouped = hitsByPath.get(hit.path);
		if (grouped === undefined) hitsByPath.set(hit.path, [hit]);
		else grouped.push(hit);
	}
	return hitsByPath;
}

function parsedRegions(
	path: string,
	hits: readonly [TextHit, ...TextHit[]],
	units: ReadonlyMap<string, IndexedCodeUnit>,
): VerifiedCodeRegion[] {
	const enclosing = enclosingCodeUnits([...units.values()].filter(hasStructuralRange),
		hits.map((hit) => ({ startByte: hit.byteStart, endByte: hit.byteEnd })));
	const regions: VerifiedCodeRegion[] = [];
	const grouped = new Map<string, { readonly unit: IndexedCodeUnit; readonly hits: [TextHit, ...TextHit[]] }>();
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
			id: unit.id, path, kind: unit.kind,
			startLine: unit.startLine, endLine: unit.endLine,
			startByte: unit.startByte, endByte: unit.endByte,
			...metadata,
			symbolRole: end !== undefined && hits.some(hit => hit.byteStart < end) ? "definition" : "enclosing",
			authority: unit.authority,
			...(unit.navigation === undefined ? {} : { navigation: unit.navigation }),
			...(unit.relationStatus === undefined ? {} : { relationStatus: unit.relationStatus }),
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

function aborted() {
	return fail("OPERATION_ABORTED", "grep was aborted.");
}
