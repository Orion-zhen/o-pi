const SENSITIVE_QUERY_NAMES = new Set([
	"token",
	"access_token",
	"refresh_token",
	"key",
	"api_key",
	"secret",
	"signature",
	"sig",
	"auth",
	"authorization",
	"session",
	"sessionid",
	"password",
	"passwd",
	"code",
	"credential",
	"jwt",
]);

const SEARCH_TRACKING_QUERY_NAMES = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"];

export function stripIpv6Brackets(hostname: string): string {
	return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

export function normalizeHostname(hostname: string): string {
	return stripIpv6Brackets(hostname).toLowerCase().replace(/\.$/u, "");
}

export function redactUrl(value: URL) {
	const url = new URL(value);
	let redacted = false;
	for (const key of url.searchParams.keys()) {
		if (!SENSITIVE_QUERY_NAMES.has(key.toLowerCase())) continue;
		url.searchParams.set(key, "REDACTED");
		redacted = true;
	}
	return { displayUrl: url.href, redacted };
}

export function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 移除网页文本可能夹带的 ANSI/OSC 终端控制序列。 */
export function stripTerminalControls(value: string): string {
	return value
		.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
		.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

export function normalizeSearchText(value: string): string {
	return stripTerminalControls(value)
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function normalizeSearchResultUrl(value: string): URL | undefined {
	const url = URL.parse(value);
	if (!url) return undefined;
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	if (url.username !== "" || url.password !== "") return undefined;
	url.hash = "";
	for (const name of SEARCH_TRACKING_QUERY_NAMES) url.searchParams.delete(name);
	return url;
}

export function matchesDomainRule(hostname: string, rules: readonly string[]): boolean {
	const host = hostname.toLowerCase();
	return rules.some((rule) => {
		const normalized = rule.toLowerCase();
		if (normalized.startsWith("*.")) {
			const suffix = normalized.slice(2);
			return host.endsWith(`.${suffix}`) && host.length > suffix.length + 1;
		}
		return host === normalized;
	});
}
