import type { WebHttpFetch } from "../network/types.ts";
import type { WebToolsConfig } from "../config-types.ts";
import type { PrivateNetworkGrant } from "../network/private-network-grant.ts";
import type { WebToolsRuntime } from "./types.ts";

export type BindWebFetch = (network: WebToolsConfig["network"], grant?: PrivateNetworkGrant) => WebHttpFetch;

export type WebSearchCapability = Pick<WebToolsRuntime, "search" | "close">;
export type WebFetchCapability = Pick<WebToolsRuntime, "fetch" | "close">;
