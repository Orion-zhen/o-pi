import { fetchHttpUrl, type HttpClientOptions } from "../network/http-client.ts";
import { validateRequestUrl } from "../network/network-policy.ts";
import { detectFileSignature } from "../../../platform/media/file-content.ts";
import { isInlineImageMime } from "../../../platform/media/image/types.ts";
import { responseMimeType } from "../network/response-body.ts";
import type {
	WebFetchFailureDetails,
	WebFetchMedia,
	WebFetchMode,
	WebFetchOmission,
} from "../core/types.ts";

import type { ContentConversion } from "../content/types.ts";
import type { HttpFetchSuccess } from "../network/types.ts";

interface PrimaryMediaResult {
	media?: WebFetchMedia;
	omission?: WebFetchOmission;
}

/** 识别直接图片响应，非图片候选交给普通内容转换器。 */
export async function directImageConversion(
	http: HttpFetchSuccess,
	mode: Exclude<WebFetchMode, "image">,
	maxBytes: number,
	mediaEnabled: boolean,
): Promise<ContentConversion | WebFetchFailureDetails | undefined> {
	const declaredMime = responseMimeType(http.headers);
	const declaredImage = declaredMime.startsWith("image/");
	if (mode !== "readable" || !(declaredMime === "" || declaredMime === "application/octet-stream" || declaredImage)) return undefined;
	if (http.bodyOmitted === "skipped_image_body") {
		return {
			text: `Image response [${declaredMime}]`,
			format: "image",
			analysis: {
				pageKind: "image",
				textSource: "metadata",
				omissions: [],
				deferredFragments: { discovered: 0, resolved: 0, limited: false },
				...(mediaEnabled ? { primaryMedia: { url: http.finalUrl } } : {}),
			},
			contentType: declaredMime,
		};
	}
	const mimeType = await detectImageMime(http.body);
	if (mimeType === undefined) {
		return declaredImage ? failure("UNSUPPORTED_CONTENT_TYPE", "response bytes are not a supported image.") : undefined;
	}
	if (http.body.byteLength > maxBytes) return failure("RESPONSE_TOO_LARGE", `image response exceeds ${maxBytes} bytes.`);
	return {
		text: `Image response [${mimeType}]`,
		format: "image",
		analysis: {
			pageKind: "image",
			textSource: "metadata",
			omissions: [],
			deferredFragments: { discovered: 0, resolved: 0, limited: false },
		},
		contentType: mimeType,
		...(mediaEnabled ? { directMedia: { data: http.body, mimeType } } : {}),
	};
}

/** 直接图片复用响应字节，HTML 主图通过同一安全 HTTP 链下载。 */
export async function resolvePrimaryMedia(
	conversion: ContentConversion,
	options: HttpClientOptions,
): Promise<PrimaryMediaResult> {
	const primary = conversion.directMedia ?? conversion.analysis.primaryMedia;
	if (primary === undefined) return {};
	if (!options.context.acceptsImages) {
		return { omission: { kind: "primary_media", reason: "model_no_image_input" } };
	}
	if ("data" in primary) return { media: primary };
	const requested = validateRequestUrl(primary.url, options.context.privateNetworkGrant?.origin);
	if ("status" in requested) return { omission: { kind: "primary_media", reason: "media_fetch_failed" } };
	const fetched = await fetchHttpUrl(requested, options, "primary-image");
	if (fetched.status === "failed") {
		return {
			omission: {
				kind: "primary_media",
				reason: fetched.details.error.code === "RESPONSE_TOO_LARGE" ? "media_too_large" : "media_fetch_failed",
			},
		};
	}
	const mimeType = await detectImageMime(fetched.body);
	if (mimeType === undefined) return { omission: { kind: "primary_media", reason: "unsupported_media_type" } };
	return { media: { data: fetched.body, mimeType } };
}

async function detectImageMime(bytes: Uint8Array): Promise<string | undefined> {
	const detected = await detectFileSignature(bytes);
	return detected && isInlineImageMime(detected.mime) ? detected.mime : undefined;
}

function failure(code: WebFetchFailureDetails["error"]["code"], message: string): WebFetchFailureDetails {
	return { status: "failed", error: { code, message } };
}
