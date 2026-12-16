import { findAll } from "./matches.ts";
import { EditContextIndex, type CodePointRange } from "./common-context.ts";
import type { EditAnchorCandidate, EditMatchHint } from "../shared/errors.ts";
import type { EditNotFoundRecovery, EditReplacement } from "./types.ts";

const CONTEXT_RADIUS = 2;
const COMPARISON_RADIUS = 3;

/** 为歧义匹配生成包含最短唯一上下文、可直接重试的替换。 */
export function buildEditMatchHints(
	text: string,
	old: string,
	replacement: string,
	starts: readonly number[],
): EditMatchHint[] {
	const index = new EditContextIndex(text);
	const ranges = starts.map((offset) => ({ offset, start: index.pointIndex(offset), end: index.pointIndex(offset + old.length) }));
	return ranges.map((range) => {
		const context = shortestUniqueContext(text, index, range, ranges);
		const relativeStart = range.offset - context.start;
		return {
			line: lineNumber(text, range.offset),
			old: context.text,
			new: `${context.text.slice(0, relativeStart)}${replacement}${context.text.slice(relativeStart + old.length)}`,
		};
	});
}

interface Context { start: number; text: string }

function shortestUniqueContext(text: string, index: EditContextIndex, range: CodePointRange, ranges: readonly CodePointRange[]): Context {
	const { offsets } = index;
	const requiredRightCounts = index.requiredRightCounts(range, ranges);
	let best: { start: number; end: number; length: number; leftCount: number } | undefined;
	for (let point = range.start, leftBoundary = offsets[point]; leftBoundary !== undefined; leftBoundary = offsets[--point]) {
		const leftCount = range.start - point;
		const requiredRightCount = requiredRightCounts[leftCount] ?? 0;
		const rightBoundary = offsets[range.end + requiredRightCount];
		if (rightBoundary === undefined) continue;
		const length = leftCount + requiredRightCount;
		if (best === undefined || length < best.length || (length === best.length && leftCount < best.leftCount)) {
			best = { start: leftBoundary, end: rightBoundary, length, leftCount };
		}
	}
	if (best !== undefined) {
		const candidate = text.slice(best.start, best.end);
		if (isUniqueOccurrenceAt(text, candidate, best.start)) return { start: best.start, text: candidate };
	}
	const maxLeftCount = range.start;
	const maxRightCount = offsets.length - 1 - range.end;
	best = { start: 0, end: text.length, length: maxLeftCount + maxRightCount, leftCount: maxLeftCount };
	let rightCount = maxRightCount;
	// 唯一上下文向左扩展后仍唯一，因此最少右侧上下文只会减少。
	for (let point = range.start, leftBoundary = offsets[point]; leftBoundary !== undefined; leftBoundary = offsets[--point]) {
		const leftCount = range.start - point;
		if (leftCount > best.length) break;
		let end = offsets[range.end + rightCount];
		if (end === undefined || !isUniqueOccurrenceAt(text, text.slice(leftBoundary, end), leftBoundary)) continue;
		while (rightCount > 0) {
			const shorterEnd = offsets[range.end + rightCount - 1];
			if (shorterEnd === undefined || !isUniqueOccurrenceAt(text, text.slice(leftBoundary, shorterEnd), leftBoundary)) break;
			rightCount -= 1;
			end = shorterEnd;
		}
		const length = leftCount + rightCount;
		if (length < best.length || length === best.length && leftCount < best.leftCount) {
			best = { start: leftBoundary, end, length, leftCount };
		}
	}
	return { start: best.start, text: text.slice(best.start, best.end) };
}

function isUniqueOccurrenceAt(text: string, candidate: string, expectedStart: number): boolean {
	const first = text.indexOf(candidate);
	return first === expectedStart && text.indexOf(candidate, first + candidate.length) === -1;
}

function lineNumber(text: string, offset: number): number {
	let line = 1;
	for (let index = 0; index < offset; index += 1) {
		if (text[index] === "\r") {
			line += 1;
			if (text[index + 1] === "\n") index += 1;
		} else if (text[index] === "\n") line += 1;
	}
	return line;
}

/** 精确匹配失败时只生成提示，不放宽替换条件。 */
export function buildEditNotFoundRecovery(
	original: string,
	text: string,
	old: string,
	previous: readonly EditReplacement[],
): EditNotFoundRecovery {
	const afterEditIndex = findIntroducingEdit(text, old, previous);
	if (afterEditIndex !== undefined) return { kind: "dependent", afterEditIndex };
	const formatCandidate = findUniqueFormatCandidate(original, old);
	if (formatCandidate !== undefined) return { kind: "format", candidate: formatCandidate };
	const candidates = buildAnchorCandidates(original, old);
	return candidates.length === 0 ? { kind: "none" } : { kind: "anchors", candidates };
}

function findIntroducingEdit(text: string, old: string, previous: readonly EditReplacement[]): number | undefined {
	let simulated = text;
	for (const [index, replacement] of previous.entries()) {
		const starts = findAll(simulated, replacement.old);
		if (starts.length === 0 || (starts.length > 1 && replacement.replace_all !== true)) return undefined;
		const inserted = replacement.new.replaceAll("\r\n", "\n");
		simulated = simulated.replaceAll(replacement.old, () => inserted);
		if (simulated.includes(old)) return index;
	}
	return undefined;
}

function normalizeLine(line: string): string {
	return line.trim().replace(/\s+/gu, " ");
}

const whitespace = /\r\n|[\r\n]|[^\S\r\n]+/gu;

function normalizeGap(gap: string, start: number, text: string): string {
	if (gap.startsWith("\r") || gap === "\n") return "\n";
	const end = start + gap.length;
	const atLineStart = start === 0 || text[start - 1] === "\n" || text[start - 1] === "\r";
	const atLineEnd = end === text.length || text[end] === "\n" || text[end] === "\r";
	return atLineStart || atLineEnd ? "" : " ";
}

function findUniqueFormatCandidate(text: string, old: string): { line: number; old: string } | undefined {
	const normalizedOld = old.replace(whitespace, normalizeGap);
	if (!normalizedOld) return;
	const source = text.replace(whitespace, normalizeGap);
	for (const variants of [[normalizedOld], boundaryLineVariants(normalizedOld)]) {
		let candidate: { start: number; end: number } | undefined;
		for (const variant of variants) {
			const start = source.indexOf(variant);
			if (start === -1) continue;
			if (candidate || source.includes(variant, start + variant.length)) return;
			candidate = { start, end: start + variant.length };
		}
		if (!candidate) continue;
		const { start, end } = originalRange(text, candidate.start, candidate.end);
		const original = text.slice(start, end);
		if (!isUniqueOccurrenceAt(text, original, start)) return;
		return { line: lineNumber(text, start), old: original };
	}
}

/** 只有唯一候选需要映回原文。依次补回被折叠的空白，无需为全文建立偏移表。 */
function originalRange(text: string, start: number, end: number) {
	for (const match of text.matchAll(whitespace)) {
		const gap = match[0];
		const width = normalizeGap(gap, match.index, text).length;
		const boundary = match.index + width;
		if (boundary > end) break;
		const removed = gap.length - width;
		if (boundary <= start) start += removed;
		end += removed;
		// 以 CRLF 结尾的候选保留完整换行，不再附加下一行缩进。
		if (gap === "\r\n" && end === match.index + gap.length) break;
	}
	return { start, end };
}

function boundaryLineVariants(text: string): string[] {
	const variants = new Set<string>();
	const firstBreak = text.indexOf("\n");
	if (firstBreak !== -1 && firstBreak + 1 < text.length) variants.add(text.slice(firstBreak + 1));
	const withoutFinalBreak = text.endsWith("\n") ? text.slice(0, -1) : text;
	const lastBreak = withoutFinalBreak.lastIndexOf("\n");
	if (lastBreak !== -1) variants.add(withoutFinalBreak.slice(0, lastBreak + (text.endsWith("\n") ? 1 : 0)));
	return [...variants].filter((variant) => variant.length > 0);
}

interface SourceLine {
	start: number;
	end: number;
	text: string;
	normalized: string;
}

interface Anchor {
	kind: "line" | "string" | "identifier";
	value: string;
	oldLine: number;
	count: number;
}

interface RankedAnchorCandidate extends EditAnchorCandidate {
	score: number;
	start: number;
	end: number;
}

function buildAnchorCandidates(text: string, old: string): EditAnchorCandidate[] {
	const fileLines = splitLines(text);
	const oldLines = splitLines(old);
	const anchors = collectAnchors(text, fileLines, oldLines);
	const ranked = new Map<string, RankedAnchorCandidate>();
	for (const anchor of anchors) {
		for (const [fileLine, candidateLine] of fileLines.entries()) {
			if (!lineHasAnchor(candidateLine, anchor)) continue;
			const snippetStartLine = Math.max(0, fileLine - CONTEXT_RADIUS);
			const snippetEndLine = Math.min(fileLines.length - 1, fileLine + CONTEXT_RADIUS);
			const first = fileLines[snippetStartLine];
			const last = fileLines[snippetEndLine];
			if (first === undefined || last === undefined) continue;
			const key = `${first.start}:${last.end}`;
			const candidate: RankedAnchorCandidate = {
				line: snippetStartLine + 1,
				text: text.slice(first.start, last.end),
				score: anchorScore(anchor) + neighborhoodScore(oldLines, fileLines, anchor.oldLine, fileLine),
				start: first.start,
				end: last.end,
			};
			const current = ranked.get(key);
			if (current === undefined || candidate.score > current.score) ranked.set(key, candidate);
		}
	}
	return [...ranked.values()]
		.sort((left, right) => right.score - left.score || left.start - right.start || left.end - right.end)
		.map(({ line, text: candidateText }) => ({ line, text: candidateText }));
}

function* collectAnchors(text: string, fileLines: readonly SourceLine[], oldLines: readonly SourceLine[]): Generator<Anchor> {
	const lineCounts = new Map<string, number>();
	for (const line of fileLines) lineCounts.set(line.normalized, (lineCounts.get(line.normalized) ?? 0) + 1);
	const occurrences = new Map<string, number>();
	for (const [oldLine, line] of oldLines.entries()) {
		const count = lineCounts.get(line.normalized);
		if (line.normalized && count) yield { kind: "line", value: line.normalized, oldLine, count };
		for (const [kind, pattern] of [
			["string", /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gu],
			["identifier", /[A-Za-z_$][A-Za-z0-9_$]*/gu],
		] as const) {
			for (const value of new Set(line.text.match(pattern))) {
				if (value.length < 3) continue;
				const count = occurrences.get(value) ?? findAll(text, value).length;
				occurrences.set(value, count);
				if (count > 0) yield { kind, value, oldLine, count };
			}
		}
	}
}

function splitLines(text: string): SourceLine[] {
	const lines: SourceLine[] = [];
	let start = 0;
	for (const match of text.matchAll(/\r\n|[\r\n]/gu)) {
		const value = text.slice(start, match.index);
		const end = match.index + match[0].length;
		lines.push({ start, end, text: value, normalized: normalizeLine(value) });
		start = end;
	}
	if (start < text.length || text.length === 0) {
		const value = text.slice(start);
		lines.push({ start, end: text.length, text: value, normalized: normalizeLine(value) });
	}
	return lines;
}

function lineHasAnchor(line: SourceLine, anchor: Anchor): boolean {
	return anchor.kind === "line" ? line.normalized === anchor.value : line.text.includes(anchor.value);
}

function anchorScore(anchor: Anchor): number {
	const weight = { string: 60, line: 40, identifier: 20 };
	return 1000 / anchor.count + weight[anchor.kind] + Math.min(anchor.value.length, 100);
}

function neighborhoodScore(
	oldLines: readonly SourceLine[],
	fileLines: readonly SourceLine[],
	oldAnchorLine: number,
	fileAnchorLine: number,
): number {
	let score = 0;
	for (let delta = -COMPARISON_RADIUS; delta <= COMPARISON_RADIUS; delta += 1) {
		const oldLine = oldLines[oldAnchorLine + delta];
		const fileLine = fileLines[fileAnchorLine + delta];
		if (oldLine === undefined || fileLine === undefined) continue;
		score += lineSimilarity(oldLine.normalized, fileLine.normalized);
	}
	return score;
}

function lineSimilarity(left: string, right: string): number {
	if (left === right) return left.length === 0 ? 2 : 20;
	const leftTokens = new Set(left.match(/[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/gu) ?? []);
	const rightTokens = new Set(right.match(/[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/gu) ?? []);
	if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
	let shared = 0;
	for (const token of leftTokens) if (rightTokens.has(token)) shared += 1;
	return Math.round((shared * 10) / Math.max(leftTokens.size, rightTokens.size));
}
