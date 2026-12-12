import { parseModuleObject, validateModuleOverrides } from "../../../shared/config/module-jsonc.ts";
import type { ModuleConfigId } from "../../../shared/config/modules.ts";
import type { Validator } from "@earendil-works/pi-schema";
import { isRecord } from "../../../../harness/platform/record.ts";
import { mergeConfigValues } from "../../../../harness/workspace/config/values.ts";

export function configAt(value: unknown, path: string): unknown {
	for (const key of path.split(".")) {
		if (!isRecord(value)) return undefined;
		value = value[key];
	}
	return value;
}

export function parseModuleDraft(id: ModuleConfigId, text: string, defaults: Record<string, unknown>, validator: Validator) {
	const parsed = parseModuleObject(text);
	if (parsed.state === "invalid") return parsed;
	const value = mergeConfigValues(defaults, parsed.value);
	return { state: parsed.state, value, ...validateModuleOverrides(id, validator, parsed.value, () => value) };
}
