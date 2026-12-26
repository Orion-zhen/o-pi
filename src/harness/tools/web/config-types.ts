import type { WebSearchProviderId } from "./core/types.ts";

export interface SearchProviderConfig {
	enabled: boolean;
	max_results: number;
	endpoint: string;
	timeout_seconds: number;
	response_bytes: number;
}

interface SearchApiProviderConfig extends SearchProviderConfig {
	api_key: string;
}

export interface WebToolsConfig {
	network: {
		proxy: { enabled: boolean; http_proxy: string; https_proxy: string; socks5_proxy: string };
		fake_ip_ranges: string[];
	};
	websearch: Record<Exclude<WebSearchProviderId, "exa_mcp">, SearchApiProviderConfig> & {
		primary_providers: WebSearchProviderId[];
		auxiliary_providers: WebSearchProviderId[];
		default_results: number;
		total_deadline_seconds: number;
		include_domains: string[];
		exclude_domains: string[];
		exa_mcp: SearchProviderConfig;
	};
	webfetch: {
		timeout_seconds: number;
		max_redirects: number;
		user_agent: string;
		readability: { char_threshold: number };
		media: { mode: "auto" | "on" | "off"; response_bytes: number };
		limits: { response_bytes: number; render_memory_mib: number; default_output_chars: number; find_max_passages: number };
		cookies: {
			enabled: boolean;
			blacklist: string[];
		};
	};
}
