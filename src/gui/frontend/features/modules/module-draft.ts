import { parseModuleObject, validateModuleOverrides } from "../../../../client/config/module-jsonc.ts";
import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";
import type { Validator } from "@earendil-works/pi-schema";
import { mergeConfigValues } from "../../../../harness/workspace/config/values.ts";

export function parseModuleDraft(id: ModuleConfigId, text: string, defaults: Record<string, unknown>, validator: Validator) {
	const parsed = parseModuleObject(text);
	if (parsed.state === "invalid") return parsed;
	const value = mergeConfigValues(defaults, parsed.value);
	return { state: parsed.state, value, ...validateModuleOverrides(id, validator, parsed.value, () => value) };
}
