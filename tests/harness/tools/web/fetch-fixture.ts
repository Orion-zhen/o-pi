import { SnapshotCache } from "../../../../src/harness/tools/web/fetch/snapshot-cache.ts";
import { defaultWebToolsConfig } from "./config-fixture.ts";
import type { ExecuteWebFetchRuntime } from "../../../../src/harness/tools/web/fetch/webfetch-tool.ts";
import type { WebHttpFetch } from "../../../../src/harness/tools/web/network/types.ts";

type RuntimeOverrides = {
	cookieStore?: ExecuteWebFetchRuntime["cookieStore"];
	context?: Partial<ExecuteWebFetchRuntime["context"]>;
};

export function useWebFetchRuntime(configure?: (runtime: ExecuteWebFetchRuntime) => void) {
	return (fetchImpl: WebHttpFetch, overrides: RuntimeOverrides = {}): ExecuteWebFetchRuntime => {
		const runtime: ExecuteWebFetchRuntime = {
			fetchImpl,
			config: defaultWebToolsConfig(),
			cookieStore: overrides.cookieStore ?? { async getCookieAccess() { return {}; }, async storeFromResponse() {} },
			snapshots: new SnapshotCache(),
			context: { acceptsImages: true },
		};
		configure?.(runtime);
		Object.assign(runtime.context, overrides.context);
		return runtime;
	};
}
