import { applyEdits, modify } from "jsonc-parser";

/** 文件缺失时用模板初始化，零字节文件只在表单中使用模板，源码保留原文。 */
export function configDraftText(original: string | null, template: string) {
	return { original, content: original ?? template, formText: original || template };
}

export function editJsonc(content: string, path: (string | number)[], value: unknown): string {
	return applyEdits(content, modify(content, path, value, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
}
