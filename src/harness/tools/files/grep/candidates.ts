import type { CodeAuthority, CodeNavigation, CodeRelationStatus } from "../../../workspace/code-index/types.ts";
import type { GrepDisplayLine, GrepMatchedBy } from "./types.ts";

export type RetrievalSource =
	| "text-literal"
	| "text-regex"
	| "text-lexical";

export type CandidateSignal =
	| "verified_enclosing_region"
	| "verified_text_line"
	| "lexical_high_coverage"
	| "related_symbol"
	| "lexical";

export interface TextHit {
	readonly path: string;
	readonly line: number;
	readonly byteStart: number;
	readonly byteEnd: number;
	/** 0-based UTF-16 offsets within lineText. */
	readonly matchStart: number;
	readonly matchEnd: number;
	readonly matchMode: "literal" | "regex";
	readonly lineText: string;
}

export interface LexicalTextAnchor {
	readonly path: string;
	readonly line: number;
	readonly byteStart: number;
	readonly byteEnd: number;
	readonly lineText: string;
	readonly matchedTerms: readonly string[];
	readonly phrase: boolean;
}

export interface RegionEvidence {
	readonly source: RetrievalSource;
	readonly rank: number;
}

interface CodeRegionBase {
	readonly id: string;
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly startByte: number;
	readonly endByte: number;
	readonly kind: string;
	readonly symbol?: string;
	readonly qualifiedSymbol?: string;
	readonly enclosingSymbol?: string;
	readonly context?: string;
	readonly declaration?: string;
	/** Internal UTF-8 boundary used only to suppress declaration-duplicate hits. */
	readonly declarationEndByte?: number;
	readonly symbolRole?: "definition" | "enclosing";
	readonly authority?: CodeAuthority;
	readonly navigation?: readonly CodeNavigation[];
	readonly relationStatus?: CodeRelationStatus;
	readonly signals: readonly [CandidateSignal, ...CandidateSignal[]];
	readonly evidence?: RegionEvidence;
}

export interface VerifiedCodeRegion extends CodeRegionBase {
	readonly queryMatch: "verified";
	readonly verifiedHits: readonly [TextHit, ...TextHit[]];
	readonly matchLines: readonly [number, ...number[]];
}

export interface SemanticMainRegion extends CodeRegionBase {
	readonly queryMatch: "semantic";
	readonly displayLines: readonly GrepDisplayLine[];
}

export type CodeRegion = VerifiedCodeRegion | SemanticMainRegion;

export type RankedRegion = CodeRegion & {
	readonly matchedBy: readonly GrepMatchedBy[];
	readonly tier: number;
	readonly fieldScore: number;
	readonly evidenceScore: number;
	readonly verifiedCoverage: number;
};

/** verified 主区域只能通过真实 TextHit 构造。 */
export function createVerifiedCodeRegion(
	input: CodeRegionBase,
	hits: readonly [TextHit, ...TextHit[]],
): VerifiedCodeRegion {
	for (const hit of hits) {
		if (hit.path !== input.path || hit.line < input.startLine || hit.line > input.endLine) {
			throw new RangeError("verified hit must belong to the region");
		}
	}
	const sortedHits: [TextHit, ...TextHit[]] = [...hits];
	sortedHits.sort((left, right) => left.line - right.line || left.byteStart - right.byteStart);
	const matchLines: [number, ...number[]] = [sortedHits[0].line];
	for (const hit of sortedHits) {
		if (hit.line !== matchLines.at(-1)) matchLines.push(hit.line);
	}
	return { ...input, queryMatch: "verified", verifiedHits: sortedHits, matchLines };
}
