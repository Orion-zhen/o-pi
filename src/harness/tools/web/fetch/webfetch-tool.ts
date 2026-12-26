import type {
	SnapshotStatus,
	WebFetchFailureDetails,
	WebFetchMode,
	WebFetchOmission,
	WebFetchParams,
	WebFetchResult,
	WebFetchSuccessDetails,
} from "../core/types.ts";
import type { WebToolsConfig } from "../config-types.ts";
import { convertPage } from "../content/content-converter.ts";
import type { WebFetchAnalysisSummary, WebFetchPdf } from "../content/types.ts";
import { fetchFailure } from "../core/runtime-errors.ts";
import { fetchHttpUrl, type HttpClientOptions } from "../network/http-client.ts";
import { validateRequestUrl } from "../network/network-policy.ts";
import type { HttpFetchSuccess, ValidatedUrl } from "../network/types.ts";
import { resolvePrimaryMedia } from "./webfetch-media.ts";
import { emptySelection, selectText, type FetchIntent } from "./text-selection.ts";
import { snapshotKeyFor, type SnapshotCache } from "./snapshot-cache.ts";
import { executePdfFetch, isPdfResponse } from "./webfetch-pdf.ts";
import { failureResult, preview, responseDetails, successContent } from "./webfetch-result.ts";

const TEXT_EXTENSIONS = { markdown: "md", text: "txt", source: "txt", json: "json", xml: "xml" };

export async function executeWebFetch(params: WebFetchParams, options: HttpClientOptions & { snapshots: SnapshotCache }): Promise<WebFetchResult> {
	const { context, snapshots, config: { webfetch } } = options;
	if (context.signal?.aborted) return failureResult(fetchFailure("ABORTED", "webfetch was aborted."));
	const intent = fetchIntent(params, webfetch.limits);
	if ("status" in intent) return failureResult(intent);
	const requested = validateRequestUrl(params.url, context.privateNetworkGrant?.origin);
	if ("status" in requested) return failureResult({ ...requested, duration_ms: Date.now() - options.startedAt });
	const { mode } = intent;
	const mediaPolicy = webfetch.media.mode;
	const mediaEnabled = mediaPolicy === "on" || mediaPolicy === "auto" && mode === "image";
	if (mode === "image" && !mediaEnabled) {
		return failureResult(fetchFailure("INVALID_ARGUMENT", "Image output is disabled by webfetch.media.mode."));
	}
	if (mode === "image" && !context.acceptsImages) {
		return failureResult(fetchFailure("UNSUPPORTED_CONTENT_TYPE", "Current model does not support images. Use readable mode for text."));
	}

	const textMode = mode === "source" ? "source" : "readable";
	const finding = params.find !== undefined;
	const firstPage = (params.offset ?? 0) === 0;
	const includeMedia = mediaEnabled && mode !== "source" && !finding && firstPage;
	const snapshotKey = snapshotKeyFor(requested, textMode, mediaEnabled, context.privateNetworkGrant);
	const useSnapshot = params.offset !== undefined || finding || params.pages !== undefined || mode === "image";
	const cached = useSnapshot ? snapshots.get(snapshotKey) : undefined;
	let snapshotStatus: SnapshotStatus = !useSnapshot ? "not_needed" : cached ? "hit" : "refetched";
	const resource = cached ?? await downloadResource(requested, textMode, includeMedia && context.acceptsImages, options);
	if ("status" in resource) return failureResult(resource);
	if ("bytes" in resource) return executePdfFetch(intent, params.pages, resource, options, snapshotKey, snapshotStatus);
	if (params.pages !== undefined) return failureResult(fetchFailure("INVALID_ARGUMENT", "pages requires a PDF response."));

	const { response } = resource;
	const page = "body" in resource ? await convertPage(resource, textMode, mediaEnabled, options) : resource;
	if ("status" in page) return failureResult({
		...page, ...responseDetails(response), duration_ms: Date.now() - options.startedAt,
	});
	if (finding && page.format === "image") {
		return failureResult({
			status: "failed", error: { code: "UNSUPPORTED_CONTENT_TYPE", message: "find requires text content, not an image response." },
			...responseDetails(response),
		});
	}
	if (!cached) {
		const stored = snapshots.set(snapshotKey, { ...page, response });
		if (stored && firstPage) snapshotStatus = "created";
	}

	const { analysis } = page;
	const selected = intent.mode === "image" ? emptySelection() : selectText(page.text, intent);
	const primary = includeMedia ? await resolvePrimaryMedia(page, options) : {};
	if ("status" in primary) return failureResult(primary);
	const { media, omission } = primary;
	if (mode === "image" && !media) {
		const failure = omission
			? fetchFailure("CONVERSION_FAILED", `Image not returned: ${omission.reason}.`)
			: fetchFailure("UNSUPPORTED_CONTENT_TYPE", "No primary image found. Use readable mode for text.");
		return failureResult({ ...failure, ...responseDetails(response) });
	}
	const omissions = mode === "image" ? [] : collectOmissions(analysis, omission, !finding);

	const format = mode === "image" ? "image" : page.format;
	const files: Pick<WebFetchSuccessDetails, "file" | "image"> = {};
	if (format !== "image" && page.text.length > webfetch.limits.default_output_chars) {
		files.file = await context.saveFile(page.text, TEXT_EXTENSIONS[format]);
	}
	if (media) {
		const key = format === "image" ? "file" : "image";
		files[key] = await context.saveFile(media.data, media.mimeType.slice("image/".length));
	}

	const details: WebFetchSuccessDetails = {
		status: "success",
		scope: page.scope,
		page_kind: analysis.pageKind,
		text_source: mode === "image" ? "metadata" : analysis.textSource,
		completeness: omissions.length === 0 ? "complete" : "partial",
		omissions,
		...responseDetails(response),
		...(page.title ? { title: page.title } : {}),
		...(page.anchor !== undefined ? { anchor: page.anchor } : {}),
		content_type: page.contentType,
		...(page.charset ? { charset: page.charset } : {}),
		format,
		...files,
		downloaded_bytes: response.downloadedBytes,
		total_chars: selected.range.total,
		range: selected.range,
		snapshot: snapshotStatus,
		deferred_fragments: analysis.deferredFragments,
		media: {
			discovered: page.directMedia !== undefined || analysis.primaryMedia !== undefined ? 1 : 0,
			returned: media ? 1 : 0,
		},
		duration_ms: Date.now() - options.startedAt,
		preview: preview(finding || mode === "image" ? selected.text : page.text),
	};
	return {
		content: successContent(details, selected.text),
		details,
		...(media && { media: [media] }),
	};
}

function fetchIntent(params: WebFetchParams, limits: WebToolsConfig["webfetch"]["limits"]): FetchIntent | WebFetchFailureDetails {
	const mode = params.mode ?? "readable";
	if (mode === "image") {
		if (params.find !== undefined || params.offset !== undefined) {
			return fetchFailure("INVALID_ARGUMENT", "image mode does not accept find or offset.");
		}
		return { mode };
	}
	return {
		mode, offset: params.offset ?? 0,
		limit: Math.max(limits.default_output_chars, params.find?.length ?? 0),
		find: params.find === undefined ? undefined : { text: params.find, maxPassages: limits.find_max_passages },
	};
}

async function downloadResource(
	requested: ValidatedUrl,
	mode: Exclude<WebFetchMode, "image">,
	canReturnImages: boolean,
	options: HttpClientOptions,
): Promise<HttpFetchSuccess | WebFetchPdf | WebFetchFailureDetails> {
	const fetched = await fetchHttpUrl(requested, options, {
		kind: "page", preferHtmlForFragment: mode === "readable", omitSupportedImageBody: !canReturnImages,
	});
	if ("status" in fetched) return fetched;
	const { response } = fetched;
	options.context.onUpdate?.({ content: "Converting...", details: { status: "progress", phase: "converting", http_status: response.httpStatus } });
	if (options.context.signal?.aborted) return fetchFailure("ABORTED", "webfetch was aborted.");
	if (!isPdfResponse(fetched)) return fetched;
	if (fetched.fragment !== "" && mode !== "source") return {
		status: "failed", error: { code: "ANCHOR_NOT_FOUND", message: "PDF selection uses pages, not URL fragments. Remove the fragment and set pages." },
		...responseDetails(response),
	};
	return { bytes: fetched.body, textPages: new Map(), response };
}

function collectOmissions(
	analysis: WebFetchAnalysisSummary,
	mediaOmission: WebFetchOmission | undefined,
	includePrimaryMedia: boolean,
): WebFetchOmission[] {
	const omissions: WebFetchOmission[] = [];
	const deferred = analysis.deferredFragments;
	if (deferred.resolved < deferred.discovered) omissions.push({ kind: "deferred_content", reason: "unresolved_declaration" });
	omissions.push(...analysis.omissions);
	if (mediaOmission !== undefined) omissions.push(mediaOmission);
	const pageKind = analysis.pageKind;
	if (includePrimaryMedia && pageKind === "video") omissions.push({ kind: "primary_media", reason: "video_not_returned" });
	if (includePrimaryMedia && pageKind === "audio") omissions.push({ kind: "primary_media", reason: "audio_not_returned" });
	return omissions;
}
