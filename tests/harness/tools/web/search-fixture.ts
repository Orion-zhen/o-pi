import { afterEach, beforeEach, vi } from "vitest";

import { createWebSearchRuntime } from "../../../../src/harness/tools/web/search/websearch-runtime.ts";
import type { WebSearchCapability } from "../../../../src/harness/tools/web/core/runtime-types.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";
import { defaultWebToolsConfig } from "./config-fixture.ts";

export function useWebSearch() {
	let config: ReturnType<typeof defaultWebToolsConfig>;
	let runtime: WebSearchCapability;
	const fetchImpl = vi.fn<WebHttpFetch>();
	beforeEach(() => {
		config = defaultWebToolsConfig();
		for (const id of [...config.websearch.primary_providers, ...config.websearch.auxiliary_providers]) config.websearch[id].enabled = false;
		config.websearch.brave_api.enabled = true;
		config.websearch.brave_api.api_key = "test-key";

		fetchImpl.mockReset().mockRejectedValue(new Error("unexpected HTTP request"));
		runtime = createWebSearchRuntime({
			loadConfig: async () => structuredClone(config),
			bindFetch: () => fetchImpl,
		});
	});
	afterEach(() => runtime.close());
	return { get config() { return config; }, get runtime() { return runtime; }, fetchImpl };
}
