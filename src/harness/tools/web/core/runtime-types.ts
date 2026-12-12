import type { WebHttpFetch } from "../network/types.ts";
import type { WebToolsConfig } from "../config-types.ts";

import type {
	WebFetchExecutionContext,
	WebFetchParams,
	WebFetchResult,
	WebSearchExecutionContext,
	WebSearchParams,
	WebSearchResult,
} from "./types.ts";

export interface WebCapabilityOptions {
	bindFetch(
		network: WebToolsConfig["network"],
		privateNetworkGrant?: WebFetchExecutionContext["privateNetworkGrant"],
	): WebHttpFetch;
	loadConfig(): Promise<WebToolsConfig>;
}

export interface WebSearchCapability {
	search(params: WebSearchParams, context: WebSearchExecutionContext): Promise<WebSearchResult>;
	close(): Promise<void>;
}

export interface WebFetchCapability {
	fetch(params: WebFetchParams, context: WebFetchExecutionContext): Promise<WebFetchResult>;
	close(): Promise<void>;
}
