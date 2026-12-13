import type { Validator } from "@earendil-works/pi-schema";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { isRecord } from "../platform/record.ts";

/** 只接受完整的 JSONC 对象。字段不符合 schema 时保留原值，供编辑器修复。 */
export function parseConfigObject(content: string, validator?: Validator) {
	const errors: ParseError[] = [];
	const raw: unknown = parse(content.replace(/^\uFEFF/u, ""), errors, { allowTrailingComma: true });
	const value = !errors.length && isRecord(raw) ? raw : undefined;
	const validation = value && validator?.validate(value);
	return {
		value,
		syntaxErrors: errors.map(({ error, offset }) => ({ error: printParseErrorCode(error), offset })),
		schemaErrors: validation && !validation.ok ? validation.errors : [],
	};
}
