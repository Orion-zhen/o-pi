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
import type { ContentConversion, WebFetchPage, WebFetchPdf } from "../content/types.ts";
import { fetchHttpUrl, type HttpClientOptions } from "../network/http-client.ts";
import { validateRequestUrl } from "../network/network-policy.ts";
import type { PrivateNetworkGrant } from "../network/private-network-grant.ts";
import type { ValidatedUrl } from "../network/types.ts";
import { directImageConversion, resolvePrimaryMedia } from "./webfetch-media.ts";
import { emptySelection, selectText, type FetchIntent } from "./text-selection.ts";
import type { SnapshotCache } from "./snapshot-cache.ts";

import { executePdfFetch, isPdfResponse } from "./webfetch-pdf.ts";
import { failureResult, preview, successContent } from "./webfetch-result.ts";

export interface ExecuteWebFetchRuntime extends Omit<HttpClientOptions, "startedAt"> {
	snapshots: SnapshotCache;
}

export async function executeWebFetch(params: WebFetchParams, runtime: ExecuteWebFetchRuntime): Promise<WebFetchResult> {
	const options = { ...runtime, startedAt: Date.now() };
	if (runtime.context.signal?.aborted) return failureResult({ status: "failed", error: { code: "ABORTED", message: "webfetch was aborted." } });
	const intent = fetchIntent(params, runtime.config.webfetch.limits);
	if ("status" in intent) return failureResult(intent);
	const { mode } = intent;
	const requested = validateRequestUrl(params.url, runtime.context.privateNetworkGrant?.origin);
	if ("status" in requested) {
		return failureResult({ ...requested, duration_ms: Date.now() - options.startedAt });
	}
	const mediaPolicy = runtime.config.webfetch.media.mode;
	const mediaEnabled = mediaPolicy === "on" || mediaPolicy === "auto" && mode === "image";
	if (mode === "image" && !mediaEnabled) {
		return failureResult({ status: "failed", error: { code: "INVALID_ARGUMENT", message: "Image output is disabled by webfetch.media.mode." } });
	}
	if (mode === "image" && runtime.context.acceptsImages !== true) {
		return failureResult({ status: "failed", error: { code: "UNSUPPORTED_CONTENT_TYPE", message: "Current model does not support images. Use readable mode for text." } });
	}
	const textMode = mode === "source" ? "source" : "readable";
	const finding = params.find !== undefined;
	const firstPage = (params.offset ?? 0) === 0;
	const includeMedia = !finding && firstPage && mediaEnabled;
	const canReturnImages = includeMedia && textMode === "readable" && runtime.context.acceptsImages === true;
	const snapshotKey = snapshotKeyFor(requested, textMode, mediaEnabled, runtime.context.privateNetworkGrant);
	const pdfKey = `pdf\0${snapshotKeyFor(requested, "readable", false, runtime.context.privateNetworkGrant)}`;
	const useSnapshot = params.offset !== undefined || finding || params.pages !== undefined || mode === "image";
	const cached = useSnapshot ? runtime.snapshots.get(snapshotKey) ?? runtime.snapshots.getPdf(pdfKey) : undefined;
	let snapshotStatus: SnapshotStatus = !useSnapshot ? "not_needed" : cached === undefined ? "refetched" : "hit";
	const page = cached ?? await readPage(requested, textMode, mediaEnabled, canReturnImages, options);
	if ("status" in page) return failureResult(page);
	if ("bytes" in page) return executePdfFetch(intent, params.pages, page, options, pdfKey, snapshotStatus);
	if (params.pages !== undefined) {
		return failureResult({ status: "failed", error: { code: "INVALID_ARGUMENT", message: "pages requires a PDF response." } });
	}
	if (finding && page.format === "image") {
		return failureResult({
			status: "failed", error: { code: "UNSUPPORTED_CONTENT_TYPE", message: "find requires text content, not an image response." },
			requested_url: page.response.requestedUrl, final_url: page.response.finalUrl, http_status: page.response.httpStatus,
		});
	}

	const selected = intent.mode === "image" ? emptySelection() : selectText(page.text, intent);
	if (snapshotStatus !== "hit" && page.format !== "image") {
		const stored = runtime.snapshots.set(snapshotKey, page);
		if (stored && firstPage) snapshotStatus = "created";
	}

	const mediaResult = includeMedia ? await resolvePrimaryMedia(page, options) : {};
	if (mode === "image" && mediaResult.media === undefined) {
		return failureResult({ status: "failed", error: {
			code: mediaResult.omission === undefined ? "UNSUPPORTED_CONTENT_TYPE" : "CONVERSION_FAILED",
			message: mediaResult.omission === undefined ? "No primary image found. Use readable mode for text." : `Image not returned: ${mediaResult.omission.reason}.`,
		}, requested_url: page.response.requestedUrl, final_url: page.response.finalUrl, http_status: page.response.httpStatus });
	}
	const omissions = mode === "image" ? [] : collectOmissions(page, mediaResult.omission, !finding);
	if (
		includeMedia
		&& page.analysis.pageKind === "image"
		&& mediaResult.media === undefined
		&& !omissions.some((item) => item.kind === "primary_media")
	) {
		omissions.push({ kind: "primary_media", reason: "media_fetch_failed" });
	}
	const response = page.response;
	const details: WebFetchSuccessDetails = {
		status: "success",
		scope: "static_response",
		page_kind: page.analysis.pageKind,
		text_source: mode === "image" ? "metadata" : page.analysis.textSource,
		completeness: omissions.length === 0 ? "complete" : "partial",
		omissions,
		requested_url: response.requestedUrl,
		final_url: response.finalUrl,
		http_status: response.httpStatus,
		...(page.title ? { title: page.title } : {}),
		...(page.anchor !== undefined ? { anchor: page.anchor } : {}),
		...(page.contentType ? { content_type: page.contentType } : {}),
		...(page.charset ? { charset: page.charset } : {}),
		format: mode === "image" ? "image" : page.format,
		downloaded_bytes: response.downloadedBytes,
		total_chars: selected.range.total,
		range: selected.range,
		authenticated: response.authenticated,
		redirect_count: response.redirectCount,
		snapshot: snapshotStatus,
		deferred_fragments: page.analysis.deferredFragments,
		media: {
			discovered: page.directMedia !== undefined || page.analysis.primaryMedia !== undefined ? 1 : 0,
			returned: mediaResult.media !== undefined ? 1 : 0,
		},
		duration_ms: Date.now() - options.startedAt,
		preview: preview(finding || mode === "image" ? selected.text : page.text),
	};
	return {
		content: successContent(details, selected.text),
		details,
		...(mediaResult.media !== undefined ? { media: [mediaResult.media] } : {}),
	};
}

function fetchIntent(params: WebFetchParams, limits: WebToolsConfig["webfetch"]["limits"]): FetchIntent | WebFetchFailureDetails {
	const mode = params.mode ?? "readable";
	if (mode === "image") {
		if (params.find !== undefined || params.offset !== undefined) {
			return { status: "failed", error: { code: "INVALID_ARGUMENT", message: "image mode does not accept find or offset." } };
		}
		return { mode };
	}
	return {
		mode, offset: params.offset ?? 0,
		limit: Math.max(limits.default_output_chars, params.find?.length ?? 0),
		find: params.find === undefined ? undefined : { text: params.find, maxPassages: limits.find_max_passages },
	};
}

async function readPage(
	requested: ValidatedUrl,
	mode: Exclude<WebFetchMode, "image">,
	mediaEnabled: boolean,
	canReturnImages: boolean,
	options: HttpClientOptions,
): Promise<WebFetchPage | WebFetchPdf | WebFetchFailureDetails> {
	const fetched = await fetchHttpUrl(requested, options, {
		imageMaxBytes: options.config.webfetch.media.response_bytes,
		preferHtmlForFragment: mode === "readable",
		omitSupportedImageBody: !canReturnImages,
	});
	if (fetched.status === "failed") return fetched.details;
	options.context.onUpdate?.({ content: "Converting...", details: { status: "progress", phase: "converting", http_status: fetched.httpStatus } });
	const response = {
		requestedUrl: fetched.requestedUrl, finalUrl: fetched.finalUrl, httpStatus: fetched.httpStatus,
		authenticated: fetched.authenticated, redirectCount: fetched.redirectCount, downloadedBytes: fetched.downloadedBytes,
	};
	if (isPdfResponse(fetched)) {
		if (fetched.fragment !== "" && mode !== "source") return {
			status: "failed", error: { code: "ANCHOR_NOT_FOUND", message: "PDF selection uses pages, not URL fragments. Remove the fragment and set pages." },
			requested_url: fetched.requestedUrl, final_url: fetched.finalUrl, http_status: fetched.httpStatus,
		};
		return { bytes: fetched.body, textPages: new Map(), response };
	}
	const direct = mode === "readable" && fetched.fragment !== ""
		? undefined
		: await directImageConversion(fetched, mode, options.config.webfetch.media.response_bytes, mediaEnabled);
	const converted = direct ?? await (await import("../content/content-converter.ts")).convertContent(
		fetched.body,
		fetched.headers,
		`${fetched.finalUrl}${fetched.fragment}`,
		mode,
		{ charThreshold: options.config.webfetch.readability.char_threshold },
		mediaEnabled,
	);
	if ("status" in converted) {
		return {
			...converted,
			requested_url: fetched.requestedUrl,
			final_url: fetched.finalUrl,
			http_status: fetched.httpStatus,
			authenticated: fetched.authenticated,
			redirect_count: fetched.redirectCount,
			duration_ms: Date.now() - options.startedAt,
		};
	}
	return { ...converted, response };
}

function collectOmissions(
	conversion: ContentConversion,
	mediaOmission: WebFetchOmission | undefined,
	includePrimaryMedia: boolean,
): WebFetchOmission[] {
	const omissions: WebFetchOmission[] = [];
	const deferred = conversion.analysis.deferredFragments;
	if (deferred.resolved < deferred.discovered) omissions.push({ kind: "deferred_content", reason: "unresolved_declaration" });
	omissions.push(...conversion.analysis.omissions);
	if (mediaOmission !== undefined) omissions.push(mediaOmission);
	const pageKind = conversion.analysis.pageKind;
	if (includePrimaryMedia && pageKind === "video") omissions.push({ kind: "primary_media", reason: "video_not_returned" });
	if (includePrimaryMedia && pageKind === "audio") omissions.push({ kind: "primary_media", reason: "audio_not_returned" });
	return omissions;
}

function snapshotKeyFor(requested: ValidatedUrl, mode: Exclude<WebFetchMode, "image">, mediaEnabled: boolean, grant: PrivateNetworkGrant | undefined): string {
	const normalized = `${requested.url}${mode === "source" ? "" : requested.fragment}`;
	const access = grant ? `${grant.scope}:${grant.origin}` : "public";
	return `${access}\0${mode}:${mediaEnabled ? "media" : "no-media"}:${normalized}`;
}
