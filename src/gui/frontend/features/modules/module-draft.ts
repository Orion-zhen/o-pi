import type { Validator } from "@earendil-works/pi-schema";
import { parseConfigDraft } from "@/forms/config-text.ts";
import { mergeConfigValues } from "../../../../harness/config/values.ts";
import type { WebToolsConfig } from "../../../../harness/tools/web/config-types.ts";
import { validSearchProviderGroups } from "../../../../harness/tools/web/search-providers/groups.ts";
import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";

export const invalidSearchGroups = "搜索引擎分组无效，请恢复默认或编辑 JSONC";

export function parseModuleDraft(id: ModuleConfigId, text: string, defaults: Record<string, unknown>, validator: Validator) {
	const parsed = parseConfigDraft(text, validator);
	if (parsed.state === "invalid") return parsed;
	const value = mergeConfigValues(defaults, parsed.value);
	if (parsed.schemaValid && id === "webTools") {
		const { websearch } = value as WebToolsConfig;
		if (!validSearchProviderGroups(websearch)) {
			return { ...parsed, value, error: invalidSearchGroups };
		}
	}
	return { ...parsed, value };
}
