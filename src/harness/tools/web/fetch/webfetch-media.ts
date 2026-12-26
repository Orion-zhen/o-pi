import { fetchHttpUrl, type HttpClientOptions } from "../network/http-client.ts";
import { validateRequestUrl } from "../network/network-policy.ts";
import { detectFileSignature } from "../../../platform/media/file-content.ts";
import { isInlineImageMime } from "../../../platform/media/image/types.ts";
import { responseMimeType } from "../network/response-body.ts";
import type {
	WebFetchFailureDetails,
	WebFetchMedia,
	WebFetchOmission,
} from "../core/types.ts";

import { fetchFailure } from "../core/runtime-errors.ts";
import type { ContentConversion } from "../content/types.ts";
import type { HttpFetchSuccess } from "../network/types.ts";

interface PrimaryMediaResult {
	media?: WebFetchMedia;
	omission?: WebFetchOmission;
}

/** 识别直接图片响应，非图片候选交给普通内容转换器。 */
export async function directImageConversion(
	http: HttpFetchSuccess,
	maxBytes: number,
	mediaEnabled: boolean,
): Promise<ContentConversion | WebFetchFailureDetails | undefined> {
	const declaredMime = responseMimeType(http.headers);
	const declaredImage = declaredMime.startsWith("image/");
	if (declaredMime && declaredMime !== "application/octet-stream" && !declaredImage) return undefined;
	const omitted = http.bodyOmitted === "skipped_image_body";
	const mimeType = omitted ? declaredMime : await detectImageMime(http.body);
	if (mimeType === undefined) {
		return declaredImage ? fetchFailure("UNSUPPORTED_CONTENT_TYPE", "response bytes are not a supported image.") : undefined;
	}
	if (http.body.byteLength > maxBytes) return fetchFailure("RESPONSE_TOO_LARGE", `image response exceeds ${maxBytes} bytes.`);
	return {
		text: `Image response [${mimeType}]`,
		format: "image",
		scope: "static_response",
		analysis: {
			pageKind: "image",
			textSource: "metadata",
			omissions: [],
			deferredFragments: { discovered: 0, resolved: 0, limited: false },
			...(mediaEnabled && omitted ? { primaryMedia: { url: http.response.finalUrl } } : {}),
		},
		contentType: mimeType,
		...(mediaEnabled && !omitted ? { directMedia: { data: http.body, mimeType } } : {}),
	};
}

/** 直接图片复用响应字节，HTML 主图通过同一安全 HTTP 链下载。 */
export async function resolvePrimaryMedia(
	conversion: ContentConversion,
	options: HttpClientOptions,
): Promise<PrimaryMediaResult | WebFetchFailureDetails> {
	const primary = conversion.directMedia ?? conversion.analysis.primaryMedia;
	if (primary === undefined) return {};
	if (!options.context.acceptsImages) return omittedMedia("model_no_image_input");
	if ("data" in primary) return { media: primary };
	const requested = validateRequestUrl(primary.url, options.context.privateNetworkGrant?.origin);
	if ("status" in requested) return omittedMedia("media_fetch_failed");
	const fetched = await fetchHttpUrl(requested, options, { kind: "image" });
	if ("status" in fetched) {
		if (fetched.error.code === "ABORTED") return fetched;
		return omittedMedia(fetched.error.code === "RESPONSE_TOO_LARGE" ? "media_too_large" : "media_fetch_failed");
	}
	const mimeType = await detectImageMime(fetched.body);
	if (mimeType === undefined) return omittedMedia("unsupported_media_type");
	return { media: { data: fetched.body, mimeType } };
}

async function detectImageMime(bytes: Uint8Array): Promise<string | undefined> {
	const detected = await detectFileSignature(bytes);
	return detected && isInlineImageMime(detected.mime) ? detected.mime : undefined;
}

function omittedMedia(reason: WebFetchOmission["reason"]): PrimaryMediaResult {
	return { omission: { kind: "primary_media", reason } };
}
