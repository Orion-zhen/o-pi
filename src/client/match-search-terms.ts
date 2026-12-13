import type { SearchExcerpt } from "../protocol/session-search.ts";

type Range = [number, number];
// 统一 sigma 的词尾形式，让分块位置不影响 Unicode 小写匹配。
const fold = (text: string) => text.toLowerCase().replace(/ς/g, "σ");

/** 仅在小写转换改变长度时，将命中区间映射回原文。 */
function originalRange(text: string, start: number, end: number): Range {
	let sourceStart = 0, sourceEnd = 0, normalized = 0;
	for (const point of text) {
		if (normalized <= start) sourceStart = sourceEnd;
		sourceEnd += point.length;
		normalized += fold(point).length;
		if (normalized >= end) break;
	}
	return [sourceStart, sourceEnd];
}

function excerpt(text: string, matches: Range[], context: number): SearchExcerpt | undefined {
	const first = Math.min(...matches.map(([, end]) => end));
	const before = Array.from(text.slice(Math.max(0, first - 2 * context), first)).slice(-context).join("");
	const after = Array.from(text.slice(first, first + 128)).slice(0, 64).join("");
	const start = first - before.length, end = first + after.length;
	const prefix = start ? "…" : "";
	const offset = start - prefix.length;
	let ranges: SearchExcerpt["ranges"] | undefined;
	for (const [from, to] of matches.sort((a, b) => a[0] - b[0])) {
		if (from < start || to > end) continue;
		const last = ranges?.at(-1);
		if (last && from - offset <= last[1]) last[1] = Math.max(last[1], to - offset);
		else if (ranges) ranges.push([from - offset, to - offset]);
		else ranges = [[from - offset, to - offset]];
	}
	return ranges && { text: prefix + before + after + (end < text.length ? "…" : ""), ranges };
}

/** 同一消息的多个文本块共同满足关键词，单个关键词不能跨块。 */
export function compileSearchTerms(query: string) {
	const terms = new Set(query.trim().split(/\s+/u).filter(Boolean).map(fold));
	if (!terms.size) throw new Error("请输入搜索关键词。");
	const context = Math.max(...Array.from(terms, term => Array.from(term).length)) + 48;
	const step = 64 * 1024;
	return (blocks: Iterable<string>): SearchExcerpt | undefined => {
		const remaining = new Set(terms);
		let preview: SearchExcerpt | undefined;
		for (const text of blocks) {
			const matches: Range[] = [];
			// 大正文只转换当前窗口，重叠区容纳最长关键词。
			for (let base = 0; base < text.length && remaining.size; base += step) {
				const chunk = text.slice(base, base + step + 2 * context);
				const lower = fold(chunk);
				for (const term of remaining) {
					const start = lower.indexOf(term);
					if (start < 0) continue;
					remaining.delete(term);
					const end = start + term.length;
					const [from, to] = lower.length === chunk.length ? [start, end] : originalRange(chunk, start, end);
					matches.push([base + from, base + to]);
				}
			}
			if (matches.length) preview ??= excerpt(text, matches, context);
			if (!remaining.size) return preview;
		}
	};
}
