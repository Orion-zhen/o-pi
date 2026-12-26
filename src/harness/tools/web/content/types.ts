import type { WebFetchMedia, WebFetchOmission, WebFetchOutputFormat, WebFetchPageKind, WebFetchSuccessDetails, WebFetchTextSource } from "../core/types.ts";
import type { HttpResponseSummary } from "../network/types.ts";

export interface ContentConversion {
	text: string;
	format: WebFetchOutputFormat;
	scope: WebFetchSuccessDetails["scope"];
	analysis: WebFetchAnalysisSummary;
	contentType: string;
	charset?: string;
	title?: string;
	anchor?: string;
	directMedia?: WebFetchMedia;
}

/** 分页所需的分析摘要，不保留 DOM 和正文副本。 */
export interface WebFetchAnalysisSummary {
	pageKind: WebFetchPageKind;
	textSource: WebFetchTextSource;
	omissions: WebFetchOmission[];
	deferredFragments: { discovered: number; resolved: number; limited: boolean };
	primaryMedia?: { url: string };
}

export interface HtmlPage {
	document: Document;
	scripts: "none" | "blocked" | "rendered";
}

export interface WebFetchPdf {
	bytes: Uint8Array;
	textPages: ReadonlyMap<number, string>;
	response: HttpResponseSummary;
}

/** 下载转换和分页缓存共用的页面，不保留 HTTP 正文或响应头对象。 */
export interface WebFetchPage extends ContentConversion {
	response: HttpResponseSummary;
}
