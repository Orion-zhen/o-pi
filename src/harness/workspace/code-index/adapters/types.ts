import type { SyntaxNode } from "../../../platform/syntax-tree/types.ts";

export interface RawUnit {
	readonly kind: string;
	readonly name: string | undefined;
	readonly qualifiedName: string | undefined;
	readonly nameNode: SyntaxNode | undefined;
	readonly bodyNode: SyntaxNode | null | undefined;
	readonly callableNode: SyntaxNode | undefined;
	/** 外部声明已拥有的匿名函数，不重复提取。 */
	readonly skipCallable: boolean;
	readonly context: string | undefined;
	readonly startChar: number;
	readonly endChar: number;
	readonly declarationEndChar: number;
}

export interface RawCall {
	readonly callee: SyntaxNode;
	readonly lookup?: SyntaxNode;
}

export interface LanguageExtractor {
	extract(node: SyntaxNode, scope: string | undefined, text: string): RawUnit | undefined;
	childScope?(node: SyntaxNode, unit: RawUnit | undefined, scope: string | undefined): string | undefined;
	isContainer?(node: SyntaxNode, unit: RawUnit): boolean;
	call(node: SyntaxNode): RawCall | undefined;
}
