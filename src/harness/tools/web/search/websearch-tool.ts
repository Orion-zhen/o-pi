import { errorContent } from "../core/runtime-errors.ts";
import type { WebSearchResult } from "../core/types.ts";
import { escapeXml } from "../network/url-utils.ts";

export function webSearchResult(details: WebSearchResult["details"]): WebSearchResult {
	if (details.status === "failed") return { content: errorContent("websearch", details.error), details };
	const body = details.results.map(({ rank, title, url, snippet }) => {
		const entry = `[${rank}] ${escapeXml(title)}\n${escapeXml(url)}`;
		return snippet ? `${entry}\n${escapeXml(snippet)}` : entry;
	}).join("\n\n");
	return { content: `<websearch>\n${body}\n</websearch>`, details };
}
