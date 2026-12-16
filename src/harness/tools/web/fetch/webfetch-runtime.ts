import { runtimeConfigFailure } from "../core/runtime-errors.ts";
import type { WebFetchCapability, WebCapabilityOptions } from "../core/runtime-types.ts";
import { SnapshotCache } from "./snapshot-cache.ts";
import type { CookieStore } from "../core/types.ts";
import { defaultCookiePath } from "../config.ts";
import type { WebToolsConfig } from "../config-types.ts";
import { executeWebFetch } from "./webfetch-tool.ts";

/** 首次允许发送 Cookie 的请求才加载 CookieJar。 */
export function createWebFetchRuntime(options: WebCapabilityOptions): WebFetchCapability {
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
				config = await options.loadConfig();
			} catch (error) {
				return runtimeConfigFailure("webfetch", error);
			}
			return executeWebFetch(params, {
				fetchImpl: options.bindFetch(config.network, context.privateNetworkGrant),
				cookieStore,
				snapshots,
				config,
				context,
			});
		},
		async close() {
			snapshots.clear();
			store = undefined;
		},
	};
}
