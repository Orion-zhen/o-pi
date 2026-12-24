import type { ParseCallback, Tree } from "web-tree-sitter";
import { loadGrammar } from "./loader.ts";
import { TREE_SITTER_LANGUAGES, type TreeSitterLanguage } from "./grammars.ts";
import type { SyntaxTreeDocument } from "./types.ts";

const PARSE_DEADLINE_MS = 250;

export class SyntaxAnalysisTimeoutError extends Error {
	constructor() {
		super("Tree-sitter parsing exceeded its deadline.");
		this.name = "SyntaxAnalysisTimeoutError";
	}
}

/** 加载和解析失败返回 undefined，取消向上传播。文档拥有独立于解析器的语法树。 */
export async function parseSyntaxTree(language: TreeSitterLanguage, text: string | ParseCallback, signal?: AbortSignal): Promise<SyntaxTreeDocument | undefined> {
	signal?.throwIfAborted();
	let tree: Tree | null = null;
	try {
		const parse = await loadGrammar(TREE_SITTER_LANGUAGES[language].grammar);
		signal?.throwIfAborted();
		const deadline = performance.now() + PARSE_DEADLINE_MS;
		tree = parse(text, { progressCallback: () => signal?.aborted || performance.now() >= deadline });
		signal?.throwIfAborted();
		if (tree === null) return undefined;
		return {
			root: tree.rootNode,
			check() {
				signal?.throwIfAborted();
				if (performance.now() >= deadline) throw new SyntaxAnalysisTimeoutError();
			},
			dispose,
		};
	} catch {
		dispose();
		signal?.throwIfAborted();
		return undefined;
	}

	function dispose(): void {
		const owned = tree;
		tree = null;
		owned?.delete();
	}
}
