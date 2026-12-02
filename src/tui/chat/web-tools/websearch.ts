import type { Theme } from "@earendil-works/pi-coding-agent";
import { arr, compile, lit, num, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatToolCard } from "../../components/tool-card.ts";
import { formatBytes, formatDuration, joinParts } from "../../components/text.ts";
import { isPlainRecord } from "../../../harness/file-tools/pi/guards.ts";
import { normalizeSearchText as clean } from "../../../harness/web-tools/network/url-utils.ts";
import { errorFields, progressCard, webToolRenderers } from "./renderers.ts";

const attemptFields = { provider: str(), role: str(), duration_ms: opt(num()) };
const attempts = arr(union([
	obj({ ...attemptFields, status: lit("success") }, { open: true }),
	obj({ ...attemptFields, status: lit("failed"), error: obj({ code: str() }, { open: true }) }, { open: true }),
]));
const success = obj({
	status: lit("success"), query: str(), providers: arr(str()), attempts, downloaded_bytes: num(), duration_ms: num(),
	results: arr(obj({ rank: num(), title: str(), url: str(), snippet: opt(str()) }, { open: true }), { minItems: 1 }),
}, { open: true });
const failure = obj({ ...errorFields, query: opt(str()), provider: opt(str()), attempts: opt(attempts) }, { open: true });
const isSearchCard = compile(union([success, failure, progressCard])).check;

export const webSearchRenderers = webToolRenderers(formatWebSearchCall, formatWebSearchResult);

function formatWebSearchCall(args: unknown, theme: Pick<Theme, "fg" | "bold">): string {
	return formatToolCard({ tool: "websearch", status: "running", target: queryForCall(args), summary: invocationSummary(args) }, theme);
}

function invocationSummary(args: unknown): string {
	const limit = isPlainRecord(args) && typeof args.limit === "number" ? `limit ${args.limit}` : undefined;
	return joinParts([limit, "adaptive routing"]);
}

function formatWebSearchResult(details: unknown, expanded: boolean, theme: Pick<Theme, "fg" | "bold">, args: unknown): string | undefined {
	if (!isSearchCard(details)) return undefined;
	switch (details.status) {
		case "success": return formatSuccess(details, expanded, theme);
		case "failed": return formatFailure(details, expanded, theme);
		case "progress": return formatToolCard({
			tool: "websearch", status: "running", target: queryForCall(args), summary: joinParts([invocationSummary(args), formatProgress(details)]),
		}, theme);
	}
}

function formatProgress(details: Static<typeof progressCard>): string {
	if (details.phase === "downloading") return details.received_bytes !== undefined ? `downloading ${formatBytes(details.received_bytes)}...` : "downloading...";
	if (details.phase === "parsing") return "parsing results...";
	return "searching...";
}

function formatSuccess(details: Static<typeof success>, expanded: boolean, theme: Pick<Theme, "fg" | "bold">): string {
	const count = details.results.length;
	const providers = details.providers.map(clean);
	const fallback = details.attempts.filter(attempt => attempt.role === "primary").length > 1;
	const header = formatToolCard({
		tool: "websearch", status: "success", target: `"${clean(details.query)}"`,
		summary: joinParts([`${count} results`, providers.join("+"), fallback ? "fallback" : undefined, formatDuration(details.duration_ms)]),
	}, theme);
	if (!expanded) return header;
	const rows = details.results.map(item => [
		`  ${item.rank}. ${truncateToWidth(clean(item.title), 120, "...")}`,
		URL.parse(item.url)?.hostname,
		item.snippet && truncateText(clean(item.snippet), 240),
		clean(item.url),
	].filter(Boolean).join("\n     "));
	return [
		header,
		`\n${rows.join("\n\n")}`,
		"",
		`  Providers       ${providers.join(", ")}`,
		`  Downloaded      ${formatBytes(details.downloaded_bytes)}`,
		`  Duration        ${formatDuration(details.duration_ms)}`,
		formatAttempts(details.attempts),
	].filter(line => line !== undefined).join("\n");
}

function formatFailure(details: Static<typeof failure>, expanded: boolean, theme: Pick<Theme, "fg" | "bold">): string {
	const code = clean(details.error.code);
	const header = formatToolCard({
		tool: "websearch", status: "error", target: `"${clean(details.query ?? "query")}"`,
		summary: joinParts([labelError(code), clean(details.error.message)]),
	}, theme);
	if (!expanded) return header;
	return [header, "", `  Error           ${code}`,
		details.http_status !== undefined ? `  Status          ${details.http_status}` : undefined,
		details.provider !== undefined ? `  Provider        ${clean(details.provider)}` : undefined,
		details.duration_ms !== undefined ? `  Duration        ${formatDuration(details.duration_ms)}` : undefined,
		formatAttempts(details.attempts),
	].filter(line => line !== undefined).join("\n");
}

function queryForCall(args: unknown): string {
	const query = isPlainRecord(args) && typeof args.query === "string" ? truncateToWidth(clean(args.query), 80, "...") : "...";
	return `"${query}"`;
}

function labelError(code: string): string {
	switch (code) {
		case "TIMEOUT": return "timeout";
		case "RESPONSE_TOO_LARGE": return "too large";
		case "UNSUPPORTED_CONTENT_TYPE": return "unsupported";
		case "NO_PROVIDER_AVAILABLE": return "all providers unavailable";
		default: return code;
	}
}

function formatAttempts(items: Static<typeof attempts> | undefined): string | undefined {
	if (!items?.length) return undefined;
	const rows = items.map(attempt => {
		const code = clean(attempt.status === "failed" ? attempt.error.code : "").padEnd(14);
		const duration = attempt.duration_ms === undefined ? "" : formatDuration(attempt.duration_ms);
		return `  ${clean(attempt.provider).padEnd(16)}${clean(attempt.role).padEnd(11)}${attempt.status.padEnd(8)}${code}${duration}`;
	});
	return ["", "  Attempts", ...rows].join("\n");
}

function truncateText(value: string, maxChars: number): string {
	return value.length <= maxChars ? value : `${value.slice(0, maxChars - 3)}...`;
}
