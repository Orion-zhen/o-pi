import type { SyntaxNode, SyntaxTreeDocument } from "../../platform/syntax-tree/types.ts";
import type { LanguageExtractor, RawUnit } from "./adapters/types.ts";
import { createSymbolId } from "./source/identity.ts";
import type { RangeIndex } from "./source/range-index.ts";
import type { SourceIndex } from "./source/source-index.ts";
import { compactDeclaration } from "./source/text.ts";
import type { CodeCallSite, SourceRange, SyntaxCodeUnit } from "./types.ts";

interface Frame {
	node: SyntaxNode;
	scope: string | undefined;
	nested: boolean;
	ownerId: string | undefined;
	skipUnit: boolean;
}

/** 同一次深度优先遍历提取声明和调用点，调用归属从函数节点开始。 */
export function extractSyntax({ root, check }: SyntaxTreeDocument, rules: LanguageExtractor, file: { id: string; path: string },
	text: string, source: SourceIndex, errors: RangeIndex<SourceRange>) {
	const units: SyntaxCodeUnit[] = [];
	const callSites: CodeCallSite[] = [];
	const stack: Frame[] = [{ node: root, scope: undefined, nested: false, ownerId: undefined, skipUnit: false }];
	for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
		check();
		const { node, scope } = frame;
		let raw = frame.skipUnit ? undefined : rules.extract(node, scope, text);
		if (frame.nested && raw?.kind === "declaration" && !raw.callableNode) raw = undefined;
		const id = raw && addUnit(raw);
		const callable = raw?.callableNode;
		const ownerId = callable?.id === node.id ? id : frame.ownerId;
		const site = rules.call(node);
		if (site) callSites.push({
			...byteRange(node), callee: byteRange(site.callee),
			...(site.lookup && { lookupByte: source.byteForChar(site.lookup.startIndex) }),
			...(ownerId !== undefined && { ownerId }),
		});
		const childScope = (raw?.callableNode ? raw.qualifiedName : rules.childScope?.(node, raw, scope)) ?? scope;
		const nested = frame.nested || (raw !== undefined && (callable !== undefined || !rules.isContainer?.(node, raw)));
		for (const child of node.namedChildren.toReversed()) {
			const bound = callable?.id === child.id;
			stack.push({ node: child, scope: childScope, nested, ownerId: bound ? id : ownerId, skipUnit: bound && raw?.skipCallable === true });
		}
	}
	units.sort((a, b) => a.startByte - b.startByte || a.endByte - b.endByte || a.kind.localeCompare(b.kind));
	return { units, callSites };

	function byteRange(node: SyntaxNode) {
		return { startByte: source.byteForChar(node.startIndex), endByte: source.byteForChar(node.endIndex) };
	}

	function addUnit(raw: RawUnit): string {
		const range = source.range(raw.startChar, raw.endChar);
		const id = createSymbolId({ fileId: file.id, kind: raw.kind, symbolName: raw.qualifiedName ?? "", startByte: range.startByte });
		units.push({
			id, path: file.path, kind: raw.kind, ...range,
			...(raw.name !== undefined && { name: raw.name }),
			...(raw.qualifiedName !== undefined && { qualifiedName: raw.qualifiedName }),
			signature: compactDeclaration(text.slice(raw.startChar, raw.declarationEndChar)),
			declarationEndByte: source.byteForChar(raw.declarationEndChar),
			syntax: {
				range, hasErrors: errors.intersects(range),
				...(raw.context !== undefined && { context: raw.context }),
				...(raw.callableNode && { callable: true }),
				...(raw.nameNode && { nameRange: byteRange(raw.nameNode) }),
				...(raw.bodyNode && { body: byteRange(raw.bodyNode) }),
			},
		});
		return id;
	}
}
