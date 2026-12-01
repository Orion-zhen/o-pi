import { SnapshotCache } from "../../../src/harness/web-tools/fetch/snapshot-cache.ts";
import type { ExecuteWebFetchRuntime } from "../../../src/harness/web-tools/fetch/webfetch-tool.ts";
import type { WebHttpFetch } from "../../../src/harness/web-tools/network/types.ts";

type RuntimeOverrides = Partial<Omit<ExecuteWebFetchRuntime, "context">> & {
	context?: Partial<ExecuteWebFetchRuntime["context"]>;
};

export function useWebFetchRuntime(configure?: (runtime: ExecuteWebFetchRuntime) => void) {
	return (fetchImpl: WebHttpFetch, overrides: RuntimeOverrides = {}): ExecuteWebFetchRuntime => {
		const runtime: ExecuteWebFetchRuntime = {
			fetchImpl,
			config: { webfetch: {
				timeout_seconds: 30, max_redirects: 3, user_agent: "WebFetchTest",
				readability: { char_threshold: 500 }, media: { mode: "auto", response_bytes: 5 * 1024 * 1024 },
				limits: { response_bytes: 10 * 1024 * 1024, default_output_chars: 20000, find_max_passages: 8 },
				cookies: { enabled: true, blacklist: [] },
			} },
			cookieStore: { async getCookieAccess() { return {}; }, async storeFromResponse() {} },
			snapshots: new SnapshotCache(),
			context: { acceptsImages: true },
		};
		configure?.(runtime);
		return { ...runtime, ...overrides, context: { ...runtime.context, ...overrides.context } };
	};
}
