import type { WebFetchErrorCode, WebFetchFailureDetails, WebFetchResult, WebSearchErrorCode, WebSearchResult } from "./types.ts";
import { escapeXml } from "../network/url-utils.ts";

export function fetchFailure(code: WebFetchErrorCode, message: string): WebFetchFailureDetails {
	return { status: "failed", error: { code, message } };
}

export function errorContent(tool: "webfetch" | "websearch", error: { code: WebFetchErrorCode | WebSearchErrorCode; message: string }): string {
	return `<error tool="${tool}" code="${escapeXml(error.code)}">\n${escapeXml(error.message)}\n</error>`;
}

export function runtimeConfigFailure(tool: "webfetch" | "websearch", error: unknown): WebFetchResult & WebSearchResult {
	const message = error instanceof Error ? error.message : String(error);
	const details = { status: "failed", error: { code: "CONFIG_ERROR", message }, duration_ms: 0 } as const;
	return { content: errorContent(tool, details.error), details };
}
