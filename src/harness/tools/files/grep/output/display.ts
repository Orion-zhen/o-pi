const DISPLAY_CODE_POINT_LIMIT = 240;

/** 在 Unicode code point 边界围绕相关位置截取单行证据。 */
export function compactDisplayLine(
	text: string,
	focusStart = 0,
	focusEnd = focusStart,
): string {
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
