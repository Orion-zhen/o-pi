import { rawUnit } from "./shared.ts";
import type { LanguageExtractor } from "./types.ts";

export const bashExtractor: LanguageExtractor = {
	extract(node, scope) {
		if (node.type !== "function_definition") return undefined;
		const name = node.childForFieldName("name");
		return name === null ? undefined : rawUnit(node, "function", name, scope, {
			body: node.childForFieldName("body"), callable: node,
		});
	},
	call(node) {
		const callee = node.type === "command" ? node.childForFieldName("name") : undefined;
		if (callee == null) return undefined;
		const word = callee.namedChildren[0];
		return { callee, ...(word?.type === "word" ? { lookup: word } : {}) };
	},
};
