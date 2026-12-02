import type { Theme } from "@earendil-works/pi-coding-agent";
import { arr, bool, compile, lit, num, obj, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { formatToolCard } from "../../components/tool-card.ts";
import { formatBytes, formatChars, formatDuration, joinParts } from "../../components/text.ts";
import { isPlainRecord } from "../../../harness/file-tools/pi/guards.ts";
import { compactUrl, shortUrlForCall, truncateMiddle } from "../../../harness/web-tools/network/url-utils.ts";
import { errorFields, progressCard, webToolRenderers } from "./renderers.ts";

const range = { start: num(), total: num(), next_offset: opt(num()) };
const success = obj({
	status: lit("success"), scope: lit("static_response"), final_url: str(), http_status: num(), format: str(),
	page_kind: str(), text_source: str(), completeness: str(), title: opt(str()), anchor: opt(str()),
	content_type: opt(str()), charset: opt(str()), downloaded_bytes: num(), total_chars: num(), preview: str(),
	pdf: opt(obj({ pages: str(), total_pages: num(), next_pages: opt(str()) }, { open: true })),
	range: union([obj({ kind: lit("read"), ...range, end: num() }, { open: true }),
		obj({ kind: lit("find"), ...range, matches: num(), passages: arr(unknown()) }, { open: true })]),
	omissions: arr(obj({ kind: str(), reason: str() }, { open: true })),
	deferred_fragments: obj({ discovered: num(), resolved: num(), limited: bool() }, { open: true }),
	media: obj({ discovered: num(), returned: num() }, { open: true }),
	authenticated: bool(), snapshot: str(), redirect_count: num(), duration_ms: num(),
}, { open: true });
const failure = obj({
	...errorFields, final_url: opt(str()), requested_url: opt(str()), authenticated: opt(bool()),
	redirect_count: opt(num()), response_preview: opt(str()),
}, { open: true });
const isFetchCard = compile(union([progressCard, success, failure])).check;

export const webFetchRenderers = webToolRenderers(formatWebFetchCall, formatWebFetchResult);

function formatWebFetchCall(args: unknown, theme: Pick<Theme, "fg" | "bold">): string {
	return formatToolCard({ tool: "webfetch", status: "running", target: shortUrlForCall(args), summary: invocationSummary(args) }, theme);
}

function invocationSummary(args: unknown): string {
	const input = isPlainRecord(args) ? args : {};
	const mode = input.mode === "source" || input.mode === "image" ? input.mode : "readable";
	const offset = typeof input.offset === "number" ? input.offset : 0;
	const finding = typeof input.find === "string";
	return joinParts([mode, typeof input.pages === "string" ? `pages ${input.pages}` : undefined, finding ? "find" : undefined,
		mode === "image" ? undefined : `${finding ? "from" : "offset"} ${offset}`]);
}

function formatWebFetchResult(details: unknown, expanded: boolean, theme: Pick<Theme, "fg" | "bold">, args: unknown): string | undefined {
	if (!isFetchCard(details)) return undefined;
	switch (details.status) {
		case "success": return formatSuccess(details, expanded, theme);
		case "failed": return formatFailure(details, expanded, theme);
		case "progress": return formatToolCard({
			tool: "webfetch", status: "running", target: shortUrlForCall(args), summary: joinParts([invocationSummary(args), formatProgress(details)]),
		}, theme);
	}
}

function formatProgress(details: Static<typeof progressCard>): string {
	if (details.phase === "redirecting") return "redirecting...";
	if (details.phase === "converting") return "converting...";
	if (details.phase === "downloading") return details.received_bytes !== undefined ? `downloading ${formatBytes(details.received_bytes)}...` : "downloading...";
	return "requesting...";
}

function formatSuccess(details: Static<typeof success>, expanded: boolean, theme: Pick<Theme, "fg" | "bold">): string {
	const range = formatRange(details);
	const omission = details.omissions[0];
	const header = formatToolCard({
		tool: "webfetch", status: "success", target: compactUrl(details.final_url),
		summary: joinParts([
			`${details.http_status}`, details.format, details.page_kind, details.text_source, range,
			details.range.next_offset !== undefined || details.pdf?.next_pages !== undefined ? "more" : undefined,
			details.completeness === "partial" ? "partial" : undefined,
			details.completeness === "partial" && omission ? `${omission.kind}:${omission.reason}` : undefined,
			details.media.returned > 0 ? `${details.media.returned} image` : undefined, formatDuration(details.duration_ms),
		]),
	}, theme);
	if (!expanded) return header;
	const response = joinParts([`${details.http_status}`, `${details.content_type ?? "unknown"} -> ${details.format}`, details.charset, formatBytes(details.downloaded_bytes)]);
	const content = joinParts([
		details.page_kind, details.text_source, details.anchor !== undefined ? `anchor #${details.anchor}` : undefined,
		details.pdf !== undefined ? `pages ${details.pdf.pages}/${details.pdf.total_pages}` : undefined, details.completeness,
		details.range.kind === "find" ? `find from ${details.range.start} of ${details.range.total}, ${range}` : `chars ${details.range.start}-${details.range.end} of ${details.range.total}`,
	]);
	const coverage = joinParts([
		details.deferred_fragments.discovered > 0 ? `deferred ${details.deferred_fragments.resolved}/${details.deferred_fragments.discovered}` : undefined,
		details.deferred_fragments.limited ? "deferred limited" : undefined,
		details.media.discovered > 0 ? `media ${details.media.returned}/${details.media.discovered}` : undefined,
		details.omissions.length > 0 ? `omitted ${details.omissions.map(item => `${item.kind}:${item.reason}`).join(", ")}` : undefined,
	]);
	const request = joinParts([
		details.authenticated ? "cookie" : undefined, `snapshot ${details.snapshot}`,
		redirects(details.redirect_count), `${details.duration_ms} ms`,
	]);
	return [
		header,
		details.title ? `  Title     ${truncateMiddle(details.title, 72)}` : undefined,
		`  URL       ${details.final_url}`,
		`  Response  ${response}`,
		`  Content   ${content}`,
		coverage ? `  Coverage  ${coverage}` : undefined,
		`  Request   ${request}`,
		details.preview ? `\n  Preview\n${indent(details.preview)}` : undefined,
	].filter(line => line !== undefined).join("\n");
}

function formatRange({ format, pdf, range, total_chars }: Static<typeof success>): string {
	if (format === "image" && pdf) return `pages ${pdf.pages}/${pdf.total_pages}`;
	if (range.kind === "find") return `${range.matches} matches, ${range.passages.length} excerpts`;
	if (range.next_offset === undefined) return formatChars(total_chars);
	return `${formatChars(range.start)}-${formatChars(range.end)} of ${formatChars(range.total)}`;
}

function formatFailure(details: Static<typeof failure>, expanded: boolean, theme: Pick<Theme, "fg" | "bold">): string {
	const status = details.http_status?.toString();
	const header = formatToolCard({
		tool: "webfetch", status: "error", target: compactUrl(details.final_url ?? details.requested_url ?? "url"),
		summary: joinParts([status, labelError(details.error.code), details.error.message]),
	}, theme);
	if (!expanded) return header;
	const error = joinParts([details.error.code, status, details.authenticated ? "cookie" : undefined, redirects(details.redirect_count),
		details.duration_ms !== undefined ? `${details.duration_ms} ms` : undefined]);
	return [header, details.final_url ? `  URL       ${details.final_url}` : undefined, `  Error     ${error}`,
		details.response_preview ? `\n  Response\n${indent(details.response_preview)}` : undefined,
	].filter(line => line !== undefined).join("\n");
}

function redirects(count: number | undefined): string | undefined {
	return count !== undefined && count > 0 ? `${count} ${count === 1 ? "redirect" : "redirects"}` : undefined;
}

function labelError(code: string): string {
	switch (code) {
		case "BLOCKED_ADDRESS": return "blocked";
		case "TIMEOUT": return "timeout";
		case "RESPONSE_TOO_LARGE": return "too large";
		case "UNSUPPORTED_CONTENT_TYPE": return "unsupported";
		default: return code;
	}
}

function indent(value: string): string {
	return value.split("\n").map(line => `  ${line}`).join("\n");
}
