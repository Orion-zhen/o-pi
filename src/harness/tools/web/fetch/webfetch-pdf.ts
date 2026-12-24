import { withPdf, type PdfDocument } from "../../../platform/media/pdf.ts";
import { formatReadRanges, mergeReadRanges, parseReadRanges, type ResolvedReadRange } from "../../../platform/text/read-ranges.ts";
import type { WebFetchPdf } from "../content/types.ts";
import type { SnapshotStatus, WebFetchMedia, WebFetchOmission, WebFetchRange, WebFetchResult, WebFetchSuccessDetails } from "../core/types.ts";
import type { HttpClientOptions } from "../network/http-client.ts";
import type { HttpFetchSuccess } from "../network/types.ts";
import { responseMimeType } from "../network/response-body.ts";
import type { SnapshotCache, SnapshotKey } from "./snapshot-cache.ts";
import { emptySelection, selectText, type FetchIntent, type TextSelection, type TextWindow } from "./text-selection.ts";
import { failureResult, preview, responseLocation, successContent } from "./webfetch-result.ts";

const MAX_IMAGE_PAGES = 20;
const MAX_TEXT_PAGES = 500;
const MAX_TEXT_CHARS = 5_000_000;

export function isPdfResponse(response: HttpFetchSuccess): boolean {
	return responseMimeType(response.headers) === "application/pdf"
		|| Buffer.from(response.body.subarray(0, 5)).toString("ascii") === "%PDF-";
}

export async function executePdfFetch(
	intent: FetchIntent,
	pages: string | undefined,
	resource: WebFetchPdf,
	options: HttpClientOptions & { snapshots: SnapshotCache },
	cacheKey: SnapshotKey,
	snapshot: SnapshotStatus,
): Promise<WebFetchResult> {
	const response = resource.response;
	const failure = (code: "INVALID_ARGUMENT" | "UNSUPPORTED_CONTENT_TYPE" | "CONVERSION_FAILED" | "ABORTED" | "TIMEOUT", message: string) => failureResult({
		status: "failed", error: { code, message }, ...responseLocation(response), duration_ms: Date.now() - options.startedAt,
	});
	if (intent.mode === "source") return failure("UNSUPPORTED_CONTENT_TYPE", "PDF has no text source. Use readable or image mode.");
	const deadline = AbortSignal.timeout(options.config.webfetch.timeout_seconds * 1000);
	const signal = options.context.signal === undefined ? deadline : AbortSignal.any([deadline, options.context.signal]);
	try {
		return await withPdf(resource.bytes, signal, async (document) => {
			const ranges = selectPages(pages, document.pageCount);
			if (typeof ranges === "string") return failure("INVALID_ARGUMENT", ranges);
			const count = ranges.reduce((sum, range) => sum + range.end - range.start + 1, 0);
			if (intent.mode !== "image" && count > MAX_TEXT_PAGES) return failure("INVALID_ARGUMENT", `PDF text selection exceeds ${MAX_TEXT_PAGES} pages. Set pages to a smaller range.`);
			const output = intent.mode === "image"
				? await renderPages(document, ranges, resource.textPages)
				: await extractText(document, ranges, resource.textPages, intent);
			signal.throwIfAborted();
			const { media, selection, omissions, textPages } = output;
			const previous = snapshot === "hit" ? resource : undefined;
			const stored = textPages !== previous?.textPages && options.snapshots.setPdf(cacheKey, { ...resource, textPages }, previous);
			const details: WebFetchSuccessDetails = {
				status: "success", scope: "static_response", page_kind: "pdf", text_source: media ? "metadata" : "pdf",
				completeness: media ? "complete" : "partial", omissions,
				...responseLocation(response),
				...(document.metadata.title ? { title: document.metadata.title } : {}),
				content_type: "application/pdf", format: media ? "image" : "text",
				pdf: { total_pages: document.pageCount, ...output.pages },
				downloaded_bytes: response.downloadedBytes, total_chars: selection.range.total, range: selection.range,
				authenticated: response.authenticated, redirect_count: response.redirectCount,
				snapshot: snapshot === "hit" ? "hit" : stored ? "created" : snapshot,
				deferred_fragments: { discovered: 0, resolved: 0, limited: false },
				media: { discovered: media ? count : 0, returned: media?.length ?? 0 },
				duration_ms: Date.now() - options.startedAt, preview: preview(selection.text),
			};
			return { content: successContent(details, selection.text), details, ...(media ? { media } : {}) };
		});
	} catch (error) {
		if (signal.aborted) return failure(options.context.signal?.aborted ? "ABORTED" : "TIMEOUT", "PDF processing was aborted.");
		return failure("CONVERSION_FAILED", error instanceof Error ? error.message : String(error));
	}
}

interface PdfOutput {
	selection: TextSelection;
	pages: { pages: string; next_pages?: string };
	omissions: WebFetchOmission[];
	textPages: WebFetchPdf["textPages"];
	media?: WebFetchMedia[];
}

async function renderPages(document: PdfDocument, ranges: ResolvedReadRange[], textPages: WebFetchPdf["textPages"]): Promise<PdfOutput> {
	const media: WebFetchMedia[] = [];
	const rendered: ResolvedReadRange[] = [];
	const remaining: ResolvedReadRange[] = [];
	for (const { start, end } of ranges) {
		const last = Math.min(end, start + MAX_IMAGE_PAGES - media.length - 1);
		if (last >= start) rendered.push({ start, end: last });
		if (last < end) remaining.push({ start: last + 1, end });
		for (let page = start; page <= last; page++) {
			const { bytes, mimeType } = await document.renderPage(page);
			media.push({ page, data: bytes, mimeType });
		}
	}
	return {
		selection: emptySelection(), omissions: [], media, textPages,
		pages: { pages: formatReadRanges(rendered), ...(remaining.length ? { next_pages: formatReadRanges(remaining) } : {}) },
	};
}

interface PageSpan { number: number; start: number; end: number }

async function extractText(document: PdfDocument, ranges: ResolvedReadRange[], cached: WebFetchPdf["textPages"], window: TextWindow): Promise<PdfOutput> {
	let textPages: Map<number, string> | undefined;
	const spans: PageSpan[] = [];
	const chunks: string[] = [];
	let length = 0;
	let emptyPages = false;
	for (const range of ranges) {
		for (let number = range.start; number <= range.end; number++) {
			let text = cached.get(number);
			if (text === undefined) {
				text = await document.readPageText(number);
				(textPages ??= new Map(cached)).set(number, text);
			}
			emptyPages ||= text.length === 0;
			const chunk = `${text}\n\n`;
			spans.push({ number, start: length, end: length + chunk.length });
			chunks.push(chunk);
			length += chunk.length;
			if (length > MAX_TEXT_CHARS) throw new Error("PDF extracted text exceeds the size limit. Set pages to a smaller range.");
		}
	}
	const text = chunks.join("");
	const { range } = selectText(text, window);
	const note = emptyPages ? '\nPages without extractable text are not searched. Use mode="image" to inspect them.' : "";
	return {
		selection: { range, text: pageText(text, range, spans) + note }, pages: { pages: formatReadRanges(ranges) }, textPages: textPages ?? cached,
		omissions: [{ kind: "pdf_content", reason: emptyPages ? "no_text_layer" : "pdf_text_only" }],
	};
}

function selectPages(value: string | undefined, total: number): ResolvedReadRange[] | string {
	if (value === undefined) return [{ start: 1, end: total }];
	const parsed = parseReadRanges(value, "pages");
	if (!parsed.ok) return parsed.message;
	for (const range of parsed.value) {
		if (range.start > total) return `pages start ${range.start} is outside 1-${total}.`;
	}
	return mergeReadRanges(parsed.value.map((range) => ({ start: range.start, end: Math.min(range.end ?? total, total) })));
}

function pageText(text: string, range: WebFetchRange, pages: PageSpan[]): string {
	const passages = range.kind === "find" ? range.passages : [{ start: range.start, end: range.end }];
	return passages.map((passage) => {
		const parts = pages.filter((page) => page.start < passage.end && page.end > passage.start).map((page) => {
			const start = Math.max(passage.start, page.start);
			const end = Math.min(passage.end, page.end);
			return `[page ${page.number}]\n${text.slice(start, end)}`;
		});
		return `${range.kind === "find" ? `[${passage.start}-${passage.end}]\n` : ""}${parts.join("\n")}`;
	}).join("\n\n");
}
