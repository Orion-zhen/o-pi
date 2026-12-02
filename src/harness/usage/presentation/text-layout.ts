import { eastAsianWidth } from "get-east-asian-width";

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** 计算纯文本 presentation 的显示列宽，不加载 Pi TUI。 */
export function visibleTextWidth(value: string): number {
	const text = value.replaceAll("\t", "   ");
	let width = 0;
	for (const { segment } of graphemeSegmenter.segment(text)) {
		width += graphemeWidth(segment);
	}
	return width;
}

/** 仅通知需要预先折行。TUI 由滚动查看器处理颜色和宽度。 */
export function wrapPlainLine(value: string, width: number): string[] {
	if (visibleTextWidth(value) <= width) return [value];
	const tokens = value.split(/(\s+)/u);
	const lines: string[] = [];
	let current = "";
	for (const token of tokens) {
		const candidate = current + token;
		if (current.length > 0 && visibleTextWidth(candidate) > width) {
			lines.push(current.trimEnd());
			current = token.trimStart();
		} else {
			current = candidate;
		}
		while (visibleTextWidth(current) > width) {
			const [head, tail] = splitVisible(current, width);
			lines.push(head);
			current = tail;
		}
	}
	if (current.length > 0) lines.push(current.trimEnd());
	return lines;
}

function splitVisible(value: string, width: number): [string, string] {
	let used = 0;
	let offset = 0;
	for (const { segment, index } of graphemeSegmenter.segment(value)) {
		const next = used + graphemeWidth(segment);
		if (next > width && offset > 0) break;
		used = next;
		offset = index + segment.length;
		if (used >= width) break;
	}
	return [value.slice(0, offset), value.slice(offset)];
}

function graphemeWidth(segment: string): number {
	const codePoint = segment.codePointAt(0);
	if (codePoint === undefined) return 0;
	if (/\p{Mark}/u.test(segment.charAt(0))) return 0;
	if (/\p{Extended_Pictographic}/u.test(segment)) return 2;
	return eastAsianWidth(codePoint);
}
