import type { SyntaxNode } from "../../../platform/syntax-tree/types.ts";
import { compactDeclaration } from "../source/text.ts";
import type { RawUnit } from "./types.ts";

interface UnitStructure {
	readonly range?: SyntaxNode;
	readonly body?: SyntaxNode | null | undefined;
	readonly callable?: SyntaxNode;
	readonly skipCallable?: true;
	readonly context?: string;
}

/** 名称节点同时给出显示名和锚点，纯文本只提供显示名。 */
export function rawUnit(node: SyntaxNode, kind: string, label: SyntaxNode | string | undefined, scope: string | undefined, structure: UnitStructure): RawUnit {
	const range = structure.range ?? node;
	const name = typeof label === "string" ? label : label?.text;
	return {
		kind, name, qualifiedName: name !== undefined && scope !== undefined ? `${scope}.${name}` : name,
		nameNode: typeof label === "string" ? undefined : label,
		bodyNode: structure.body, callableNode: structure.callable, skipCallable: structure.skipCallable === true,
		context: structure.context, startChar: range.startIndex, endChar: range.endIndex,
		declarationEndChar: structure.body?.startIndex ?? range.endIndex,
	};
}

export function identifierBinding(declaration: SyntaxNode, name: SyntaxNode | null | undefined) {
	return name?.type === "identifier" ? { name, declaration } : undefined;
}

/** 单标识符绑定和匿名表达式共用范围投影，绑定及调用前缀由语言适配器识别。 */
export function functionUnit(node: SyntaxNode, scope: string | undefined, text: string, body: SyntaxNode | null,
	binding?: { name: SyntaxNode; declaration: SyntaxNode }, call?: SyntaxNode | null): RawUnit {
	if (binding !== undefined) {
		return {
			...rawUnit(node, "function", binding.name, scope, { body, callable: node }),
			startChar: binding.declaration.startIndex,
		};
	}
	let start = call?.startIndex ?? node.startIndex;
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	if (/^\s*(?:return\s+)?$/u.test(text.slice(lineStart, start))) start = lineStart;
	const end = body?.startIndex ?? node.endIndex;
	return rawUnit(node, "function", undefined, scope, {
		context: compactDeclaration(text.slice(start, end + (text[end] === "{" ? 1 : 0))), body, callable: node,
	});
}

export function firstNamedChild(node: SyntaxNode, types: readonly string[]): SyntaxNode | undefined {
	return node.namedChildren.find((child) => types.includes(child.type));
}
