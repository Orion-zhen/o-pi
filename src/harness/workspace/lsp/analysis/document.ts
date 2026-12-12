import type { DocumentSymbol, SymbolInformation } from "vscode-languageserver-protocol";
import { createFileIdentity, createSymbolId } from "../../code-index/source/identity.ts";
import type { SourceIndex } from "../../code-index/source/source-index.ts";
import { containsRange } from "../../code-index/units/structure.ts";
import { compactDeclaration } from "../../code-index/source/text.ts";
import type { CodeSymbolStructure, SymbolCodeUnit } from "../../code-index/types.ts";
import { symbolKindName } from "./symbols.ts";
import type { LspDocumentSymbols } from "../types.ts";
import { fileUriToPath } from "../protocol/uri.ts";

/** 按当前文档快照校验 LSP 符号，保留层级和选择范围。 */
export function analyzeLspDocument(document: { path: string; filePath: string }, index: SourceIndex, symbols: LspDocumentSymbols): SymbolCodeUnit[] | undefined {
	const fileId = createFileIdentity(document.path).id;
	const units = new Map<string, SymbolCodeUnit>();
	if (!symbols.every(symbol => visit(symbol))) return undefined;
	return [...units.values()].sort((left, right) => left.startByte - right.startByte
		|| left.endByte - right.endByte || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

	function visit(symbol: DocumentSymbol | SymbolInformation, parent?: SymbolCodeUnit): boolean {
		if ("selectionRange" in symbol && "range" in symbol) {
			const range = index.rangeForPositions(symbol.range);
			const selection = index.rangeForPositions(symbol.selectionRange);
			if (!range || !selection || !containsRange(range, selection)) return false;
			const unit = add(symbol, { type: "document", range, selection, ...(parent && { parentId: parent.id }) }, parent?.qualifiedName ?? parent?.name);
			return !symbol.children || symbol.children.every(child => visit(child, unit));
		}
		if (fileUriToPath(symbol.location.uri) !== document.filePath) return true;
		const range = index.rangeForPositions(symbol.location.range);
		if (!range) return false;
		add(symbol, { type: "location", range }, symbol.containerName?.trim() ? symbol.containerName : undefined);
		return true;
	}

	function add(symbol: DocumentSymbol | SymbolInformation, structure: CodeSymbolStructure, container: string | undefined): SymbolCodeUnit {
		const { range, parentId } = structure;
		const qualifiedName = container === undefined ? undefined : `${container}.${symbol.name}`;
		const kind = symbolKindName(symbol.kind);
		const line = index.lineAt(range.startLine - 1);
		const signature = compactDeclaration(line.text);
		const unit: SymbolCodeUnit = {
			id: `lsp:${createSymbolId({ fileId, kind, symbolName: qualifiedName ?? symbol.name, startByte: range.startByte })}`,
			path: document.path, kind, name: symbol.name, ...range, symbol: structure,
			...(parentId === undefined ? {} : { parentId }),
			...(qualifiedName === undefined ? {} : { qualifiedName }),
			...(signature === "" ? {} : { signature, declarationEndByte: line.endByte }),
		};
		units.set(unit.id, unit);
		return unit;
	}
}
