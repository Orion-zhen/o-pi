import assert from "node:assert/strict";
import type { TextHit, VerifiedCodeRegion } from "../candidates.ts";
import type { GrepDisplayLine } from "../types.ts";

const DISPLAY_CODE_POINT_LIMIT = 240;

export function verifiedDisplayLines(region: VerifiedCodeRegion, limit: number): GrepDisplayLine[] {
	const hits: TextHit[] = [];
	for (const hit of region.verifiedHits) {
		if (hit.line === hits.at(-1)?.line || declarationCoversHit(region, hit)) continue;
		hits.push(hit);
	}
	const count = Math.min(limit, hits.length);
	return Array.from({ length: count }, (_, i) => {
		const index = count === 1 ? 0 : Math.round(i * (hits.length - 1) / (count - 1));
		const hit = hits[index];
		assert(hit);
		return { line: hit.line, text: compactDisplayLine(hit.lineText, hit.matchStart, hit.matchEnd), type: "match" };
	});
}

function declarationCoversHit(region: VerifiedCodeRegion, hit: TextHit): boolean {
	const declaration = region.context ?? region.declaration;
	if (declaration === undefined || region.declarationEndByte === undefined || hit.byteEnd > region.declarationEndByte || hit.matchEnd <= hit.matchStart) return false;
	const matched = hit.lineText.slice(hit.matchStart, hit.matchEnd).trim();
	return matched.length > 0 && declaration.includes(matched);
}

/** 在 Unicode code point 边界围绕相关位置截取单行证据。 */
export function compactDisplayLine(text: string, focusStart: number, focusEnd: number): string {
	const limit = DISPLAY_CODE_POINT_LIMIT;
	if (text.length <= limit) return text;
	const points = [...text];
	if (points.length <= limit) return text;
	const start = codePointOffset(text, focusStart);
	const end = Math.max(start, codePointOffset(text, focusEnd));
	const focusMiddle = Math.floor((start + end) / 2);
	const middleWidth = limit - 6;
	const left = focusMiddle - Math.floor(middleWidth / 2);
	if (left <= 0) return points.slice(0, limit - 3).join("") + "...";
	if (left + middleWidth >= points.length) return "..." + points.slice(3 - limit).join("");
	return "..." + points.slice(left, left + middleWidth).join("") + "...";
}

export function firstTermFocus(text: string, terms: readonly string[]): { readonly start: number; readonly end: number } {
	const lower = text.toLocaleLowerCase();
	let best: { readonly start: number; readonly end: number } | undefined;
	for (const term of terms) {
		const start = lower.indexOf(term.toLocaleLowerCase());
		if (start < 0) continue;
		const candidate = { start, end: start + term.length };
		if (best === undefined || candidate.start < best.start || (candidate.start === best.start && candidate.end > best.end)) best = candidate;
	}
	return best ?? { start: 0, end: 0 };
}

function codePointOffset(text: string, utf16Offset: number): number {
	return [...text.slice(0, Math.max(0, Math.min(text.length, utf16Offset)))].length;
}
