export function normalizeText(value: string | null | undefined): string | undefined {
	return value?.normalize("NFKC").replace(/\s+/gu, " ").trim() || undefined;
}

export function comparableText(value: string | null | undefined): string {
	return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function uniqueHeading(headings: Iterable<Element>): string | undefined {
	let title: string | undefined;
	for (const node of headings) {
		const text = normalizeText(node.textContent);
		if (!text) continue;
		if (title) return;
		title = text;
	}
	return title;
}

export function schemaType(value: string): string {
	return value.toLowerCase().split(/[/:#]/u).filter(Boolean).at(-1) ?? "";
}

export function positiveDimension(value: string | null): number | undefined {
	if (value === null || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function parseHttpUrl(value: string | null | undefined, baseUrl: string): URL | undefined {
	if (!value?.trim()) return;
	const url = URL.parse(value, baseUrl);
	if (url?.protocol === "http:" || url?.protocol === "https:") return url;
}

export function httpUrlWithoutFragment(value: string | null | undefined, baseUrl: string): string | undefined {
	const url = parseHttpUrl(value, baseUrl);
	if (!url) return;
	url.hash = "";
	return url.href;
}
