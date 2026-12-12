import { parseModuleObject } from "../../../shared/config/module-jsonc.ts";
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

export function parseModuleDraft(text: string, defaults: Record<string, unknown>, validator: Validator) {
	let overrides: Record<string, unknown>;
	try { overrides = parseModuleObject(text); }
	catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return { state: "invalid" as const, overrides: undefined, value: undefined, error: error.message };
	}
	const error = validator.check(overrides) ? "" : `配置不符合 schema: ${JSON.stringify(validator.errors(overrides))}`;
	return { state: "parsed" as const, overrides, value: mergeConfigValues(defaults, overrides), error };
}
