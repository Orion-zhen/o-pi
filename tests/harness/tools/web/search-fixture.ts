import { afterEach, beforeEach, expect, vi } from "vitest";

import type { WebToolsConfig } from "../../../../src/harness/tools/web/config-types.ts";
import type { WebSearchCapability } from "../../../../src/harness/tools/web/core/runtime-types.ts";
import type { WebSearchItem, WebSearchProviderId } from "../../../../src/harness/tools/web/core/types.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { createWebSearchRuntime } from "../../../../src/harness/tools/web/search/websearch-runtime.ts";
import { httpResponse } from "../../../helpers/http.ts";
import { mockWebToolsConfig } from "./config-fixture.ts";

export type ApiProvider = Exclude<WebSearchProviderId, "exa_mcp">;
type SearchConfig = WebToolsConfig["websearch"];

export function apiResponse<T extends WebSearchItem>(id: ApiProvider, results: T[]) {
	const body = id === "brave_api" ? { grounding: { generic: results } }
		: id === "anysearch" ? { code: 0, data: { results } } : { results };
	return httpResponse(200, JSON.stringify(body), { "content-type": "application/json" });
}

function braveOnly(search: SearchConfig) {
	for (const id of [...search.primary_providers, ...search.auxiliary_providers]) search[id].enabled = false;
	search.brave_api.enabled = true;
	search.brave_api.api_key = "test-key";
}

export function useWebSearch(configure: (search: SearchConfig) => void = braveOnly) {
	let config: WebToolsConfig;
	let runtime: WebSearchCapability;
	const fetchImpl = vi.fn<WebHttpFetch>();
	beforeEach(() => {
		config = mockWebToolsConfig();
		configure(config.websearch);
		fetchImpl.mockReset().mockRejectedValue(new Error("unexpected HTTP request"));
		runtime = createWebSearchRuntime(() => fetchImpl);
	});
	afterEach(() => runtime.close());

	function selectApi(id: ApiProvider) {
		config.websearch.brave_api.enabled = false;
		const provider = config.websearch[id];
		provider.enabled = true;
		provider.api_key = "test-key";
		return provider;
	}

	function singleRequest() {
		expect(fetchImpl).toHaveBeenCalledOnce();
		const request = fetchImpl.mock.calls[0];
		if (!request) throw new Error("missing HTTP request");
		return request;
	}

	return { get config() { return config.websearch; }, get runtime() { return runtime; }, fetchImpl, selectApi, singleRequest };
}

export function waitForAbort(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

export function requestGate() {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	return {
		started: started.promise,
		wait() { started.resolve(); return release.promise; },
		release: release.resolve,
	};
}
