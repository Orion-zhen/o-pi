import type { Node } from "web-tree-sitter";

export type SyntaxNode = Node;

export interface SyntaxTreeDocument {
	readonly root: SyntaxNode;
	/** 分析超时或取消时抛出异常。 */
	check(): void;
	/** 释放底层 WebAssembly 语法树，可重复调用。 */
	dispose(): void;
}
