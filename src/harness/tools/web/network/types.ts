import type { WebFetchFailureDetails } from "../core/types.ts";

export interface ValidatedUrl {
	url: URL;
	displayUrl: string;
	redacted: boolean;
	fragment: string;
}

export interface HttpResponseSummary {
	requestedUrl: string;
	finalUrl: string;
	httpStatus: number;
	authenticated: boolean;
	redirectCount: number;
	downloadedBytes: number;
}

export interface HttpFetchSuccess {
	response: HttpResponseSummary;
	/** 留给内容选区，HTTP 请求不发送 fragment。 */
	fragment: string;
	headers: WebHttpHeaders;
	body: Uint8Array;
	/** 明确不会返回直接图片时，只读响应头并取消正文。 */
	bodyOmitted?: "skipped_image_body";
}

export type HttpFetchResult = HttpFetchSuccess | WebFetchFailureDetails;

export interface WebHttpHeaders {
	get(name: string): string | null;
	getSetCookie(): string[];
}

export interface WebHttpResponse {
	readonly status: number;
	readonly statusText: string;
	readonly headers: WebHttpHeaders;
	readonly body: WebHttpBody | null;
}

export interface WebHttpBody {
	getReader(): WebHttpBodyReader;
	cancel(): Promise<void>;
}

export interface WebHttpBodyReader {
	read(): Promise<ReadableStreamReadResult<Uint8Array>>;
	cancel(): Promise<void>;
}

/** 重定向由安全网络边界显式处理。 */
export type WebHttpFetch = (input: URL, init: {
	method: "GET" | "POST" | "DELETE";
	redirect: "manual";
	signal: AbortSignal;
	headers: Record<string, string>;
	body?: string;
}) => Promise<WebHttpResponse>;
