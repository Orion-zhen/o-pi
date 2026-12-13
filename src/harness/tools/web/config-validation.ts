import { ConfigError } from "../../config/error.ts";
import ipaddr from "ipaddr.js";
import type { WebToolsConfig } from "./config-types.ts";
import { validSearchProviderGroups } from "./search-providers/groups.ts";
import { WEB_SEARCH_PROVIDER_IDS } from "./core/types.ts";
import { guardPublicHttpUrlLiteral } from "./network/url-guard.ts";
import { normalizeDomains } from "./search-providers/query.ts";

export function resolveWebToolsConfig(raw: WebToolsConfig): WebToolsConfig {
	const { network, websearch, webfetch } = raw;
	if (!validSearchProviderGroups(websearch)) {
		throw new ConfigError("websearch provider groups must contain every provider exactly once.", { field: "websearch.primary_providers" });
	}
	const include_domains = normalizeDomains(websearch.include_domains);
	const exclude_domains = normalizeDomains(websearch.exclude_domains);
	if (include_domains.some(domain => exclude_domains.includes(domain))) {
		throw new ConfigError("websearch include_domains and exclude_domains must not overlap.", { field: "websearch.include_domains" });
	}
	validateProxyConfig(network.proxy);
	validateFakeIpRanges(network.fake_ip_ranges);
	for (const provider of WEB_SEARCH_PROVIDER_IDS) validateProviderUrl(provider, websearch[provider].endpoint);
	return { network, websearch: { ...websearch, include_domains, exclude_domains }, webfetch };
}

function validateProxyConfig(proxy: WebToolsConfig["network"]["proxy"]): void {
	const endpoints = [
		["http_proxy", proxy.http_proxy, new Set(["http:", "https:"])],
		["https_proxy", proxy.https_proxy, new Set(["http:", "https:"])],
		["socks5_proxy", proxy.socks5_proxy, new Set(["socks5:"])],
	] as const;
	if (proxy.enabled && endpoints.every(([, value]) => value === "")) {
		throw new ConfigError("network.proxy.enabled requires at least one proxy endpoint.", { field: "network.proxy.enabled" });
	}
	for (const [field, value, protocols] of endpoints) validateProxyUrl(field, value, protocols);
}

function validateProxyUrl(field: string, value: string, protocols: ReadonlySet<string>): void {
	if (value === "") return;
	const invalid = () => new ConfigError(`network.proxy.${field} must be a valid proxy URL.`, { field: `network.proxy.${field}` });
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw invalid();
	}
	if (
		!protocols.has(url.protocol)
		|| url.hostname === ""
		|| url.port === "0"
		|| (url.pathname !== "" && url.pathname !== "/")
		|| url.search !== ""
		|| url.hash !== ""
	) {
		throw invalid();
	}
}

function validateProviderUrl(provider: string, value: string): void {
	try {
		guardPublicHttpUrlLiteral(value);
	} catch (error) {
		throw new ConfigError(`${provider}.endpoint is not an allowed public HTTP URL.`, {
			field: `websearch.${provider}.endpoint`, error: error instanceof Error ? error.message : String(error),
		});
	}
}

function validateFakeIpRanges(ranges: string[]): void {
	const benchmark = ipaddr.parseCIDR("198.18.0.0/15");
	for (const range of ranges) {
		let parsed: [ipaddr.IPv4 | ipaddr.IPv6, number];
		try {
			parsed = ipaddr.parseCIDR(range);
		} catch {
			throw new ConfigError("fake_ip_ranges must contain valid CIDR ranges.", { field: "network.fake_ip_ranges" });
		}
		if (!cidrInside(parsed, benchmark)) {
			throw new ConfigError("fake_ip_ranges only supports subnets inside 198.18.0.0/15.", { field: "network.fake_ip_ranges" });
		}
	}
}

function cidrInside(child: [ipaddr.IPv4 | ipaddr.IPv6, number], parent: [ipaddr.IPv4 | ipaddr.IPv6, number]): boolean {
	if (child[0].kind() !== parent[0].kind() || child[1] < parent[1]) return false;
	return child[0].match(parent);
}
