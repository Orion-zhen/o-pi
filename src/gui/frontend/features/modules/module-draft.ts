import type { Validator } from "@earendil-works/pi-schema";
import { parseConfigDraft } from "@/forms/config-text.ts";
import { ConfigError } from "../../../../harness/config/error.ts";
import { mergeConfigValues } from "../../../../harness/config/values.ts";
import type { WebToolsConfig } from "../../../../harness/tools/web/config-types.ts";
import { resolveWebToolsConfig } from "../../../../harness/tools/web/config-validation.ts";
import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";

export const invalidSearchGroups = "搜索引擎分组无效，请恢复默认或编辑 JSONC";

export function parseModuleDraft(id: ModuleConfigId, text: string, defaults: Record<string, unknown>, validator: Validator) {
	const parsed = parseConfigDraft(text, validator);
	if (parsed.state === "invalid") return parsed;
	const value = mergeConfigValues(defaults, parsed.value);
	const draft = { ...parsed, value, formError: parsed.error };
	if (!parsed.schemaValid || id !== "webTools") return draft;
	try {
		resolveWebToolsConfig(value as WebToolsConfig);
		return draft;
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		const field = error.details?.field;
		if (field === "websearch.primary_providers") return { ...draft, error: invalidSearchGroups };
		const message = webConfigMessage(field, error.message);
		return { ...draft, error: message, formError: message };
	}
}

function webConfigMessage(field: unknown, message: string) {
	switch (field) {
		case "websearch.include_domains": return "包含域名和排除域名不能重叠。";
		case "network.proxy.enabled": return "启用代理后，请至少填写一个代理地址。";
		case "network.proxy.http_proxy": return "HTTP 代理地址无效，请填写 HTTP 或 HTTPS 地址。";
		case "network.proxy.https_proxy": return "HTTPS 代理地址无效，请填写 HTTP 或 HTTPS 地址。";
		case "network.proxy.socks5_proxy": return "SOCKS5 代理地址无效，请填写 SOCKS5 地址。";
		case "network.fake_ip_ranges": return "fake_ip_ranges 必须填写 198.18.0.0/15 范围内的有效 CIDR 网段。";
	}
	if (typeof field === "string" && field.endsWith(".endpoint")) return `${field} 接口地址必须是无凭据的公网 HTTP 或 HTTPS 地址。`;
	return message;
}
