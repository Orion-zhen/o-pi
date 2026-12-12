import { WEB_SEARCH_PROVIDER_IDS, type WebSearchProviderId } from "./core/types.ts";

/** 各项已由 schema 或表单选项校验，合并两组后每个引擎必须恰好出现一次。 */
export function validSearchProviderGroups(primary: readonly string[], auxiliary: readonly string[]): boolean {
	const count = WEB_SEARCH_PROVIDER_IDS.length;
	return primary.length + auxiliary.length === count && new Set([...primary, ...auxiliary]).size === count;
}

export interface SearchProviderConfig {
	enabled: boolean;
	max_results: number;
	endpoint: string;
	timeout_seconds: number;
	response_bytes: number;
}

export interface SearchApiProviderConfig extends SearchProviderConfig {
	api_key: string;
}

export interface WebToolsConfig {
	network: {
		proxy: { enabled: boolean; http_proxy: string; https_proxy: string; socks5_proxy: string };
		fake_ip_ranges: string[];
	};
	websearch: {
		primary_providers: WebSearchProviderId[];
		auxiliary_providers: WebSearchProviderId[];
		default_results: number;
		total_deadline_seconds: number;
		include_domains: string[];
		exclude_domains: string[];
		brave_api: SearchApiProviderConfig;
		exa_api: SearchApiProviderConfig;
		exa_mcp: SearchProviderConfig;
		tavily: SearchApiProviderConfig;
		tinyfish: SearchApiProviderConfig;
		anysearch: SearchApiProviderConfig;
	};
	webfetch: {
		timeout_seconds: number;
		max_redirects: number;
		user_agent: string;
		readability: { char_threshold: number };
		media: { mode: "auto" | "on" | "off"; response_bytes: number };
		limits: { response_bytes: number; default_output_chars: number; find_max_passages: number };
		cookies: {
			enabled: boolean;
			blacklist: string[];
		};
	};
}
