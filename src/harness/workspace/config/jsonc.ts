import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

export function parseJsonc(content: string) {
	const errors: ParseError[] = [];
	const value: unknown = parse(content.replace(/^\uFEFF/u, ""), errors, { allowTrailingComma: true });
	return { value, errors: errors.map(({ error, offset }) => ({ error: printParseErrorCode(error), offset })) };
}
