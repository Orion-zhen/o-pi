import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { isRecord } from "../../../harness/platform/record.ts";

export function parseModuleObject(content: string): Record<string, unknown> {
	const errors: ParseError[] = [];
	const value: unknown = parse(content.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true });
	if (errors.length) throw new SyntaxError(`JSONC 错误: ${errors.map(({ error, offset }) => `${printParseErrorCode(error)} @${offset}`).join(", ")}`);
	if (!isRecord(value)) throw new SyntaxError("JSONC 必须是有效对象。");
	return value;
}
