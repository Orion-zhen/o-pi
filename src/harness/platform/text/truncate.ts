export function formatSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes}B`;
	} else if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)}KB`;
	} else {
		return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
	}
}
export function sliceHead(text: string, maxUnits: number): string {
	const end = Math.max(0, maxUnits);

	return isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))
		? text.slice(0, end - 1)
		: text.slice(0, end);
}

export function sliceTail(text: string, maxUnits: number): string {
	if (maxUnits <= 0) return "";
	const start = Math.max(0, text.length - maxUnits);
	return isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))
		? text.slice(start + 1)
		: text.slice(start);
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

export function truncateText(text: string, maxChars: number): string {
	return text.length > maxChars ? `${sliceHead(text, maxChars - 3)}...` : text;
}
