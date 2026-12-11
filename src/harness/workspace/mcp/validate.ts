import { validateMcpServerConfig as validateMcpServerFields } from "@earendil-works/pi-mcp";
import type { McpServerConfig, McpExposure } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../../config/values.ts";

const MCP_EXPOSURES = ["codemode", "deferred", "direct", "hidden"];
function toolPatternRegExp(pattern: string): RegExp {
	const source = pattern
		.split("*")
		.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${source}$`);
}

function isClientMetadataDocumentCallback(callbackUrl: string | undefined): boolean {
	if (callbackUrl === undefined) return true;
	const url = new URL(callbackUrl);
	return url.hostname !== "[::1]" && url.pathname === "/callback";
}

const EXPOSURE_VALUES: ReadonlySet<string> = new Set(MCP_EXPOSURES);

function isExposure(value: unknown): value is McpExposure {
	return typeof value === "string" && EXPOSURE_VALUES.has(value);
}

function resolveExposureAlias(value: unknown): unknown {
	return value === "codemode-deferred" ? "codemode" : value;
}

function resolveExposureAliases(value: Record<string, unknown>): Record<string, unknown> {
	const { exposure, toolExposure } = value;
	const resolved: Record<string, unknown> = { ...value };
	if (exposure !== undefined) resolved.exposure = resolveExposureAlias(exposure);
	if (isRecord(toolExposure)) {
		resolved.toolExposure = Object.fromEntries(
			Object.entries(toolExposure).map(([tool, entry]) => [tool, resolveExposureAlias(entry)]),
		);
	}
	return resolved;
}

export function getMcpToolExposure(config: McpServerConfig, toolName: string): McpExposure {
	const overrides = config.toolExposure ?? {};
	const exact = overrides[toolName];
	if (exact !== undefined) return exact;
	for (const [pattern, exposure] of Object.entries(overrides)) {
		if (pattern.includes("*") && toolPatternRegExp(pattern).test(toolName)) return exposure;
	}
	return config.exposure ?? "codemode";
}

function checkExposures(entry: Record<string, unknown>): string | undefined {
	const { exposure, toolExposure } = entry;
	const exposures = MCP_EXPOSURES.map((value) => `"${value}"`).join(", ");
	if (exposure !== undefined && !isExposure(exposure)) return `exposure must be one of ${exposures}`;
	if (toolExposure !== undefined) {
		if (!isRecord(toolExposure)) return "toolExposure must map tool names to exposures";
		for (const [tool, value] of Object.entries(toolExposure)) {
			if (!isExposure(value)) return `toolExposure "${tool}" must be one of ${exposures}`;
		}
	}
	return undefined;
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function checkAuth(auth: unknown, url: string): string | undefined {
	if (auth === undefined) return undefined;
	if (!isRecord(auth) || typeof auth.provider !== "string" || !auth.provider) {
		return "auth.provider must be a provider name";
	}
	const parsed = new URL(url);
	if (parsed.protocol !== "https:" && !LOOPBACK_HOSTS.includes(parsed.hostname)) {
		return "auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]";
	}
	return undefined;
}

export function validateMcpServerConfig(name: string, raw: unknown): McpServerConfig | string {
	const result = validateMcpServerFields(name, isRecord(raw) ? resolveExposureAliases(raw) : raw, {
		checkMetadataDocumentCallback: (callbackUrl) =>
			isClientMetadataDocumentCallback(callbackUrl)
				? undefined
				: 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback',
	});
	if (result.kind === "invalid") return result.error;
	const error =
		checkExposures(result.config) ??
		(result.kind === "http" ? checkAuth(result.config.auth, result.config.url) : undefined);
	if (error) return `server "${name}": ${error}`;
	return result.config as McpServerConfig;
}
