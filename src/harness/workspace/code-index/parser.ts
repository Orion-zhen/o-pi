import { parseSyntaxTree, SyntaxAnalysisTimeoutError } from "../../platform/syntax-tree/parser.ts";
import { languageFromPath } from "../../platform/syntax-tree/grammars.ts";
import type { SyntaxNode } from "../../platform/syntax-tree/types.ts";
import { createFileIdentity } from "./source/identity.ts";
import { extractSyntax } from "./extract.ts";
import { LANGUAGE_EXTRACTORS } from "./language-registry.ts";
import { RangeIndex } from "./source/range-index.ts";
import { SourceIndex } from "./source/source-index.ts";
import { linkCodeUnits } from "./units/structure.ts";
import type { SourceRange, SyntaxFileIndex } from "./types.ts";

/** 解析结果保留错误区域。取消直接传播，调用方不把恢复节点当作可靠边界。 */
export async function analyzeCodeFile(filePath: string, text: string, signal?: AbortSignal): Promise<SyntaxFileIndex> {
	const file = createFileIdentity(filePath);
	const language = languageFromPath(filePath);
	if (language === "text") return { path: file.path, status: "unsupported", units: [] };
	const document = await parseSyntaxTree(language, text, signal);
	if (!document) return { path: file.path, status: "error", units: [] };
	try {
		const source = new SourceIndex(text, document.check);
		const parseErrors = syntaxErrors(document.root, source, document.check);
		const errors = new RangeIndex(parseErrors, range => range);
		const { units, callSites } = extractSyntax(document, LANGUAGE_EXTRACTORS[language], file, text, source, errors);
		return { path: file.path, status: "parsed", units: linkCodeUnits(units), parseErrors, callSites };
	} catch (error) {
		if (error instanceof SyntaxAnalysisTimeoutError) return { path: file.path, status: "error", units: [] };
		throw error;
	} finally {
		document.dispose();
	}
}

function syntaxErrors(root: SyntaxNode, source: SourceIndex, check: () => void): SourceRange[] {
	const errors: SourceRange[] = [];
	const stack = [root];
	for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
		check();
		if (node.isError || node.isMissing) errors.push(source.range(node.startIndex, node.endIndex));
		else if (node.hasError) for (const child of [...node.children].reverse()) stack.push(child);
	}
	return errors;
}
