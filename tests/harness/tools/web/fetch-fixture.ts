import { assert, expect, vi } from "vitest";

import type { WebToolsConfig } from "../../../../src/harness/tools/web/config-types.ts";
import type { WebFetchExecutionContext, WebFetchErrorCode, WebFetchParams, WebFetchResult } from "../../../../src/harness/tools/web/core/types.ts";
import { SnapshotCache } from "../../../../src/harness/tools/web/fetch/snapshot-cache.ts";
import { executeWebFetch } from "../../../../src/harness/tools/web/fetch/webfetch-tool.ts";
import type { WebHttpBodyReader, WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { defaultWebToolsConfig } from "./config-fixture.ts";

export type PageSource = string | Uint8Array | WebHttpFetch;

export type MediaMode = WebToolsConfig["webfetch"]["media"]["mode"];
export interface PageOptions {
	contentType?: string;
	acceptsImages?: boolean;
	mediaMode?: MediaMode;
}

export const textOnly: WebFetchExecutionContext = {
	acceptsImages: false,
	saveFile: async (_data, extension) => `/tmp/page.${extension}`,
};

export function fetchPage(url: string, source: PageSource, { contentType = "text/plain", acceptsImages = true, mediaMode }: PageOptions = {}) {
	const requests: string[] = [];
	const respond: WebHttpFetch = typeof source === "function" ? source : async () => httpResponse(200, source, { "content-type": contentType });
	const { webfetch } = defaultWebToolsConfig();
	if (mediaMode !== undefined) webfetch.media.mode = mediaMode;
	const context = { ...textOnly, acceptsImages };
	const snapshots = new SnapshotCache();
	const read = (params: Partial<WebFetchParams> = {}) => executeWebFetch({ url, ...params }, {
		fetchImpl(target, init) {
			requests.push(target.href);
			return respond(target, init);
		},
		config: { webfetch }, context, snapshots, startedAt: Date.now(),
		cookieStore: { async getCookieAccess() { return {}; }, async storeFromResponse() {} },
	});
	return { webfetch, context, read, requests };
}

export function expectFailure({ details }: WebFetchResult, code: WebFetchErrorCode) {
	expect(details, code).toMatchObject({ status: "failed", error: { code } });
}

export function success({ details }: WebFetchResult) {
	if (details.status !== "success") throw new Error(`${details.error.code}: ${details.error.message}`);
	return details;
}

export function nextOffset(result: WebFetchResult) {
	const { next_offset } = success(result).range;
	assert.isDefined(next_offset, "missing next_offset");
	return next_offset;
}

export function imageStream(contentType: string, readChunk: WebHttpBodyReader["read"]) {
	const read = vi.fn(readChunk);
	const cancel = vi.fn(async () => undefined);
	const body = { getReader: () => ({ read, cancel }), cancel };
	return { read, cancel, response: { status: 200, statusText: "OK", headers: new Headers({ "content-type": contentType }), body } };
}
