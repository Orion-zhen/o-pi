import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import type { Validator } from "@earendil-works/pi-schema";
import { isRecord } from "../../../harness/platform/record.ts";
import { validSearchProviderGroups, type WebToolsConfig } from "../../../harness/tools/web/config-types.ts";
import type { ModuleConfigId } from "./modules.ts";

export const invalidSearchGroups = "搜索引擎分组无效，请恢复默认或编辑 JSONC";

export function validateModuleOverrides(id: ModuleConfigId, validator: Validator, overrides: Record<string, unknown>, effective: () => unknown) {
	if (!validator.check(overrides)) return { schemaValid: false, error: `配置不符合 schema: ${JSON.stringify(validator.errors(overrides))}` };
	if (id === "webTools") {
		const { websearch } = effective() as WebToolsConfig;
		if (!validSearchProviderGroups(websearch.primary_providers, websearch.auxiliary_providers)) return { schemaValid: true, error: invalidSearchGroups };
	}
	return { schemaValid: true, error: "" };
}

export function parseModuleObject(content: string) {
	const errors: ParseError[] = [];
	const value: unknown = parse(content.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true });
	if (!errors.length && isRecord(value)) return { state: "parsed" as const, value, error: "" };
	const error = errors.length ? `JSONC 错误: ${errors.map(({ error, offset }) => `${printParseErrorCode(error)} @${offset}`).join(", ")}`
		: "JSONC 必须是有效对象。";
	return { state: "invalid" as const, value: undefined, error };
}
