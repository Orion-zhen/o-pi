import { runtimeConfigFailure } from "../core/runtime-errors.ts";
import type { WebFetchCapability, BindWebFetch } from "../core/runtime-types.ts";
import { SnapshotCache } from "./snapshot-cache.ts";
import type { CookieStore } from "../core/types.ts";
import { defaultCookiePath, loadWebToolsConfig } from "../config.ts";
import type { WebToolsConfig } from "../config-types.ts";
import { executeWebFetch } from "./webfetch-tool.ts";

/** 首次允许发送 Cookie 的请求才加载 CookieJar。 */
export function createWebFetchRuntime(bindFetch: BindWebFetch): WebFetchCapability {
	const snapshots = new SnapshotCache();
	let store: Promise<CookieStore> | undefined;
	const cookies = () => store ??= import("./cookie-store.ts").then(({ NetscapeCookieStore }) => new NetscapeCookieStore(defaultCookiePath()));
	const cookieStore: CookieStore = {
		async getCookieAccess(url) { return (await cookies()).getCookieAccess(url); },
		async storeFromResponse(url, headers) { return (await cookies()).storeFromResponse(url, headers); },
	};

	return {
		async fetch(params, context) {
			let config: WebToolsConfig;
			try {
				config = await loadWebToolsConfig();
			} catch (error) {
				return runtimeConfigFailure("webfetch", error);
			}
			return executeWebFetch(params, {
				fetchImpl: bindFetch(config.network, context.privateNetworkGrant),
				cookieStore, snapshots, config, context, startedAt: Date.now(),
			});
		},
		async close() {
			snapshots.clear();
			store = undefined;
		},
	};
}
