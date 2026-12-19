import { parse as parseContentTypeHeader } from "content-type";

import type { ContentConversion, HtmlReadabilityOptions } from "./types.ts";
import type { WebHttpHeaders } from "../network/types.ts";
import type { WebFetchFailureDetails, WebFetchMode, WebFetchOutputFormat } from "../core/types.ts";
import { fetchFailure } from "../core/runtime-errors.ts";

/** Decode lightweight text directly; load the DOM/Readability/Turndown graph only for readable HTML. */
export async function convertContent(
	body: Uint8Array,
	headers: WebHttpHeaders,
	finalUrl: string,
	mode: Exclude<WebFetchMode, "image">,
	readability: HtmlReadabilityOptions,
	mediaEnabled: boolean,
): Promise<ContentConversion | WebFetchFailureDetails> {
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

	const decoded = decodeBytes(body, parameters["charset"]);
	const normalized = decoded.text.replace(/\r\n?/g, "\n");
	const format = mode === "source" ? "source" : kind;
	if (format === "html") {
		try {
			return (await import("./html-content-converter.ts")).htmlToMarkdown(normalized, finalUrl, mime, readability, decoded.charset, mediaEnabled);
		} catch (error) {
			return fetchFailure("CONVERSION_FAILED", error instanceof Error ? error.message : String(error));
		}
	}
	return {
		text: normalized,
		format,
		analysis: {
			pageKind: "generic", textSource: "body", omissions: [],
			deferredFragments: { discovered: 0, resolved: 0, limited: false },
		},
		...(mime ? { contentType: mime } : {}),
		charset: decoded.charset,
	};
}

function classifyMime(mime: string): WebFetchOutputFormat | "html" | "binary" {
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
