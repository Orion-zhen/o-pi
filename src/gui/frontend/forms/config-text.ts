import type { Validator } from "@earendil-works/pi-schema";
import { applyEdits, modify } from "jsonc-parser";
import { parseConfigObject } from "../../../harness/config/jsonc.ts";

/** 文件缺失时用模板初始化，零字节文件只在表单中使用模板，源码保留原文。 */
export function configDraftText(original: string | null, template: string) {
	return { original, content: original ?? template, formText: original || template };
}

export function editJsonc(content: string, path: (string | number)[], value: unknown): string {
	return applyEdits(content, modify(content, path, value, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
}

export function parseConfigDraft(content: string, validator?: Validator) {
	const { value, syntaxErrors, schemaErrors } = parseConfigObject(content, validator);
	if (!value) {
		const error = syntaxErrors.length ? `JSONC 错误: ${syntaxErrors.map(({ error, offset }) => `${error} @${offset}`).join(", ")}`
			: "JSONC 必须是有效对象。";
		return { state: "invalid" as const, value, error };
	}
	const error = schemaErrors.length ? `配置不符合 schema: ${JSON.stringify(schemaErrors)}` : "";
	return { state: "parsed" as const, value, schemaValid: !schemaErrors.length, error };
}
