import type { HttpFetchResult, HttpFetchSuccess, ValidatedUrl, WebHttpFetch, WebHttpResponse } from "./types.ts";
import type { WebToolsConfig } from "../config-types.ts";
import { fetchFailure } from "../core/runtime-errors.ts";

import type {
	CookieAccess,
	CookieStore,
	WebFetchExecutionContext,
	WebFetchFailureDetails,
} from "../core/types.ts";
import { isInlineImageMime } from "../../../platform/media/image/types.ts";
import { classifyNetworkError, networkErrorMessage } from "./errors.ts";
import { validateRequestUrl } from "./network-policy.ts";
import { cancelBody, readLimitedResponseBody, responseContentLength, responseMimeType, waitWithSignal, type DownloadBudget } from "./response-body.ts";
import { matchesDomainRule } from "./url-utils.ts";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IMAGE_ACCEPT = "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1";
const HTML_ACCEPT_HEADER = "text/html, application/xhtml+xml;q=0.9, */*;q=0.1";
const ACCEPT_HEADER = "text/markdown, text/plain;q=0.9, application/json;q=0.9, application/xml;q=0.8, text/html;q=0.8, */*;q=0.1";

export interface HttpClientOptions {
	fetchImpl: WebHttpFetch;
	cookieStore: CookieStore;
	config: Pick<WebToolsConfig, "webfetch">;
	context: WebFetchExecutionContext;
	startedAt: number;
}

type HttpResource =
	| { kind: "page"; preferHtmlForFragment: boolean; omitSupportedImageBody: boolean }
	| { kind: "image" }
	| { kind: "script"; signal: AbortSignal; budget: DownloadBudget };

function acceptHeader(resource: HttpResource, fragment: string) {
	if (resource.kind === "image") return IMAGE_ACCEPT;
	if (resource.kind === "script") return "*/*";
	return resource.preferHtmlForFragment && fragment !== "" ? HTML_ACCEPT_HEADER : ACCEPT_HEADER;
}

/** 首次目标由调用边界校验，重定向在请求链内逐跳校验。 */
export async function fetchHttpUrl(requested: ValidatedUrl, options: HttpClientOptions, resource: HttpResource): Promise<HttpFetchResult> {
	if (resource.kind === "script") return fetchWithinDeadline(requested, options, resource, resource.signal);
	const deadline = createDeadline(options.config.webfetch.timeout_seconds * 1000);
	const requestSignal = options.context.signal === undefined ? deadline.signal : AbortSignal.any([options.context.signal, deadline.signal]);
	try {
		return await fetchWithinDeadline(requested, options, resource, requestSignal);
	} finally {
		deadline.dispose();
	}
}

async function fetchWithinDeadline(
	requested: ValidatedUrl,
	options: HttpClientOptions,
	resource: HttpResource,
	signal: AbortSignal,
): Promise<HttpFetchResult> {
	let current = requested;
	let fragment = requested.fragment;
	let redirectCount = 0;
	let authenticated = false;

	function failure(details: WebFetchFailureDetails, httpStatus?: number, finalUrl: string | null = current.displayUrl): WebFetchFailureDetails {
		return {
			...details,
			requested_url: requested.displayUrl,
			...(finalUrl !== null && { final_url: finalUrl }),
			...(httpStatus !== undefined && { http_status: httpStatus }),
			authenticated,
			redirect_count: redirectCount,
			duration_ms: Date.now() - options.startedAt,
		};
	}

	const abortCode = () => options.context.signal?.aborted ? "ABORTED" : "TIMEOUT";

	function networkFailure(error: unknown): HttpFetchResult {
		const code = signal.aborted ? abortCode() : classifyNetworkError(error);
		return failure(fetchFailure(code, networkErrorMessage(error)));
	}

	function success(response: WebHttpResponse, body: Uint8Array, omitted?: HttpFetchSuccess["bodyOmitted"]): HttpFetchSuccess {
		return {
			response: {
				requestedUrl: requested.displayUrl, finalUrl: current.displayUrl, httpStatus: response.status,
				authenticated, redirectCount, downloadedBytes: body.byteLength,
			},
			fragment, headers: response.headers, body,
			...(omitted !== undefined && { bodyOmitted: omitted }),
		};
	}

	try {
		while (true) {
			const currentUrl = current.url;
			options.context.onUpdate?.({
				content: redirectCount > 0 ? "Redirecting..." : "Requesting...",
				details: { status: "progress", phase: redirectCount > 0 ? "redirecting" : "requesting", redirect_count: redirectCount },
			});

			const cookiesAllowed = options.config.webfetch.cookies.enabled
				&& !matchesDomainRule(currentUrl.hostname, options.config.webfetch.cookies.blacklist);
			const cookieAccess: CookieAccess | WebFetchFailureDetails = cookiesAllowed
				? await waitWithSignal(signal, () => options.cookieStore.getCookieAccess(currentUrl))
				: {};
			if ("status" in cookieAccess) return failure(cookieAccess);
			if (cookieAccess.header !== undefined) authenticated = true;

			let response: WebHttpResponse;
			try {
				response = await waitWithSignal(signal, () => options.fetchImpl(currentUrl, {
					method: "GET",
					redirect: "manual",
					signal,
					headers: {
						"User-Agent": options.config.webfetch.user_agent,
						Accept: acceptHeader(resource, fragment),
						"Accept-Encoding": "gzip, deflate, br",
						...(cookieAccess.header !== undefined ? { Cookie: cookieAccess.header } : {}),
					},
				}));
			} catch (error) {
				return networkFailure(error);
			}
			const saveCookies = () => cookiesAllowed
				? waitWithSignal(signal, () => options.cookieStore.storeFromResponse(currentUrl, response.headers.getSetCookie()))
				: Promise.resolve(undefined);

			if (REDIRECT_STATUSES.has(response.status)) {
				cancelBody(response.body);
				const cookieError = await saveCookies();
				if (cookieError !== undefined) return failure(cookieError);
				if (redirectCount >= options.config.webfetch.max_redirects) {
					return failure(fetchFailure("TOO_MANY_REDIRECTS", "redirect limit exceeded."), response.status);
				}
				const location = response.headers.get("location");
				if (location === null) return failure(fetchFailure("HTTP_ERROR", "redirect response has no Location header."), response.status);
				redirectCount += 1;
				const next = validateRequestUrl(location, options.context.privateNetworkGrant?.origin, currentUrl);
				if ("status" in next) return failure(next, response.status, next.requested_url ?? null);
				if (resource.kind === "script" && next.url.origin !== requested.url.origin) {
					return failure(fetchFailure("BLOCKED_ADDRESS", "Cross-origin script redirect."));
				}
				current = next;
				// Location 没有 fragment 时继承原锚点，显式 # 则清空。
				if (location.includes("#")) fragment = next.fragment;
				continue;
			}

			const mime = responseMimeType(response.headers);
			if (
				resource.kind === "page" && resource.omitSupportedImageBody
				&& response.status >= 200 && response.status < 300
				&& isInlineImageMime(mime)
			) {
				cancelBody(response.body);
				const cookieError = await saveCookies();
				if (cookieError !== undefined) return failure(cookieError, response.status);
				return success(response, new Uint8Array(), "skipped_image_body");
			}

			const expected = responseContentLength(response.headers);
			let lastUpdate = 0;
			const onProgress = (received?: number) => {
				if (received !== undefined) {
					const now = Date.now();
					if (now - lastUpdate < 500) return;
					lastUpdate = now;
				}
				const bytes = received ?? expected;
				options.context.onUpdate?.({
					content: bytes !== undefined ? `Downloading ${bytes} bytes...` : "Downloading...",
					details: {
						status: "progress", phase: "downloading", http_status: response.status,
						...(received !== undefined && { received_bytes: received }),
						...(expected !== undefined && { expected_bytes: expected }),
						...(received === undefined && { redirect_count: redirectCount }),
					},
				});
			};
			onProgress();
			const { media, limits } = options.config.webfetch;
			const budget = resource.kind === "script" ? resource.budget : {
				remaining: resource.kind === "image" || mime.startsWith("image/") ? media.response_bytes : limits.response_bytes,
			};
			const body = await readLimitedResponseBody(response, { budget, signal, onProgress });
			if (body.status === "failed") {
				const code = body.code === "ABORTED" ? abortCode() : body.code;
				return failure(fetchFailure(code, body.message), response.status);
			}
			// 普通响应仍在正文读取成功后更新 Cookie，超限或下载失败不更新。
			const cookieError = await saveCookies();
			if (cookieError !== undefined) return failure(cookieError, response.status);
			if (resource.kind !== "script" && (response.status < 200 || response.status >= 300)) {
				return failure({
					status: "failed",
					error: { code: "HTTP_ERROR", message: `${response.status} ${response.statusText || "HTTP error"}` },
					response_preview: previewText(body.bytes),
				}, response.status);
			}
			return success(response, body.bytes);
		}
	} catch (error) {
		// Cookie 存储本身不接受 signal，只在取消时转换等待错误。
		if (signal.aborted) return networkFailure(error);
		throw error;
	}
}

function createDeadline(durationMs: number): { signal: AbortSignal; dispose: () => void } {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new DOMException("webfetch deadline exceeded.", "TimeoutError")), durationMs);
	return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

function previewText(bytes: Uint8Array): string {
	return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/\r\n?/g, "\n").trim().slice(0, 500);
}
