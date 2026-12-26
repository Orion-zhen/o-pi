import { parse as parseContentTypeHeader } from "content-type";

import type { ContentConversion } from "./types.ts";
import type { WebFetchFailureDetails, WebFetchMode } from "../core/types.ts";
import { fetchFailure } from "../core/runtime-errors.ts";
import { directImageConversion } from "../fetch/webfetch-media.ts";
import type { HttpClientOptions } from "../network/http-client.ts";
import type { HttpFetchSuccess } from "../network/types.ts";

export async function convertPage(
	fetched: HttpFetchSuccess,
	mode: Exclude<WebFetchMode, "image">,
	mediaEnabled: boolean,
	options: HttpClientOptions,
): Promise<ContentConversion | WebFetchFailureDetails> {
	const { body, headers, response, fragment } = fetched;
	const { webfetch } = options.config;
	if (mode === "readable" && !fragment) {
		const image = await directImageConversion(fetched, webfetch.media.response_bytes, mediaEnabled);
		if (image) return image;
	}

	const finalUrl = response.finalUrl + fragment;
	const { type: mime, parameters } = parseContentTypeHeader(headers.get("content-type") ?? "text/plain");
	let kind = classifyMime(mime);
	if (mode === "readable") {
		const url = new URL(finalUrl);
		// 部分站点为 HTML 文件发送纯文本或二进制类型。
		if (/\.html?$/i.test(url.pathname)) kind = "html";
		if (url.hash !== "" && kind !== "html") {
			return fetchFailure("ANCHOR_NOT_FOUND", "Native anchors require HTML. Retry without the fragment to read this response.");
		}
	}
	if (kind === "binary") return fetchFailure("UNSUPPORTED_CONTENT_TYPE", `${mime || "binary content"} is not supported.`);
	if (body.subarray(0, 4096).includes(0)) return fetchFailure("UNSUPPORTED_CONTENT_TYPE", "binary content is not supported.");

	const { text, charset } = decodeBytes(body, parameters["charset"]);
	const normalized = text.replace(/\r\n?/g, "\n");
	const format = mode === "source" ? "source" : kind;
	if (format === "html") {
		const [{ parsePage }, { htmlToMarkdown }] = await Promise.all([
			import("../render/render-page.ts"), import("./html-content-converter.ts"),
		]);
		try {
			const page = await parsePage(normalized, response, options);
			return htmlToMarkdown(page, { finalUrl, mime, charset, charThreshold: webfetch.readability.char_threshold, mediaEnabled });
		} catch (error) {
			if (options.context.signal?.aborted) return fetchFailure("ABORTED", "webfetch was aborted.");
			if (error instanceof DOMException && error.name === "TimeoutError") return fetchFailure("TIMEOUT", "Page rendering timed out.");
			return fetchFailure("CONVERSION_FAILED", error instanceof Error ? error.message : String(error));
		}
	}
	return {
		text: normalized,
		format,
		scope: "static_response",
		analysis: {
			pageKind: "generic", textSource: "body", omissions: [],
			deferredFragments: { discovered: 0, resolved: 0, limited: false },
		},
		contentType: mime,
		charset,
	};
}

function classifyMime(mime: string): "html" | "json" | "xml" | "text" | "binary" {
	if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
	if (mime === "application/json" || mime.endsWith("+json")) return "json";
	if (mime === "application/xml" || mime === "text/xml" || mime.endsWith("+xml")) return "xml";
	if (mime.startsWith("text/") || mime === "application/javascript" || mime === "application/x-javascript") return "text";
	return "binary";
}

function decodeBytes(body: Uint8Array, charset?: string): { text: string; charset: string } {
	const normalized = (charset || "utf-8").toLowerCase();
	const label = normalized === "utf8" ? "utf-8" : normalized;
	try {
		let bytes = body;
		if (label === "utf-8" && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) bytes = body.slice(3);
		return { text: new TextDecoder(label, { fatal: false }).decode(bytes), charset: label };
	} catch {
		return { text: new TextDecoder("utf-8", { fatal: false }).decode(body), charset: "utf-8" };
	}
}
