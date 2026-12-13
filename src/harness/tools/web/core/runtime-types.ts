import type { WebHttpFetch } from "../network/types.ts";
import type { WebToolsConfig } from "../config-types.ts";
import type { WebFetchExecutionContext, WebToolsRuntime } from "./types.ts";

export interface WebCapabilityOptions {
	bindFetch(
		network: WebToolsConfig["network"],
		privateNetworkGrant?: WebFetchExecutionContext["privateNetworkGrant"],
	): WebHttpFetch;
	loadConfig(): Promise<WebToolsConfig>;
}

export type WebSearchCapability = Pick<WebToolsRuntime, "search" | "close">;
export type WebFetchCapability = Pick<WebToolsRuntime, "fetch" | "close">;
