import type { AnalyzedFileIndex, ByteRange, CodeStructureIssue, CodeSymbolStructure, CodeSyntaxStructure, IndexedCodeUnit, SymbolCodeUnit, SyntaxFileIndex } from "../types.ts";
import { RangeIndex } from "../source/range-index.ts";

export function containsRange(outer: ByteRange, inner: ByteRange): boolean {
	return outer.startByte <= inner.startByte && inner.endByte <= outer.endByte;
}

/** 导航位置和错误恢复节点不能作为可靠的包围范围。 */
export function hasStructuralRange(unit: IndexedCodeUnit): boolean {
	return unit.symbol?.type === "document" || unit.syntax !== undefined && !unit.syntax.hasErrors;
}

export function linkCodeUnits<T extends IndexedCodeUnit>(units: readonly T[]): T[] {
	const stack: IndexedCodeUnit[] = [];
	const parents = new Map<string, string>();
	for (const unit of units.filter(hasStructuralRange).sort((a, b) => a.startByte - b.startByte || b.endByte - a.endByte)) {
		for (let parent = stack.at(-1); parent !== undefined; parent = stack.at(-1)) {
			if (containsRange(parent, unit)
				&& (parent.startByte < unit.startByte || unit.endByte < parent.endByte)) {
				parents.set(unit.id, parent.id);
				break;
			}
			stack.pop();
		}
		if (unit.structureConflict === undefined) stack.push(unit);
	}
	return units.map((unit) => {
		const parentId = unit.symbol?.parentId ?? parents.get(unit.id);
		if (parentId === unit.parentId) return unit;
		const linked = { ...unit };
		if (parentId === undefined) delete linked.parentId;
		else linked.parentId = parentId;
		return linked;
	});
}

/** 同一快照内按声明锚点关联。LSP 范围优先，冲突和歧义保留双方，不按名称猜测。 */
export function mergeCodeStructure(syntax: SyntaxFileIndex, semantic?: readonly SymbolCodeUnit[]): AnalyzedFileIndex {
	if (semantic === undefined) return syntax;
	const { matches, claims } = matchDeclarations(syntax.units, semantic);
	const units: IndexedCodeUnit[] = [];
	const conflicts = new Map<string, "range" | "ambiguous">();
	const mergedIds = new Map<string, string>();
	for (const { symbol, candidates } of matches) {
		if (candidates.length === 0) {
			units.push(symbol);
			continue;
		}
		const unique = candidates.length === 1 ? candidates[0] : undefined;
		if (!unique || claims.get(unique.id) !== 1) {
			for (const candidate of candidates) conflicts.set(candidate.id, "ambiguous");
			units.push({ ...symbol, structureConflict: "ambiguous" });
		} else if (symbol.symbol.type === "document" && unique.syntax.body && !containsRange(symbol, unique.syntax.body)) {
			conflicts.set(unique.id, "range");
			units.push({ ...symbol, structureConflict: "range" });
		} else {
			mergedIds.set(unique.id, symbol.id);
			units.push({ ...unique, ...symbol,
				...(symbol.symbol.type === "location" ? unique.syntax.range : {}),
				signature: unique.signature, declarationEndByte: unique.declarationEndByte,
			});
		}
	}
	for (const unit of syntax.units) {
		if (mergedIds.has(unit.id)) continue;
		const conflict = conflicts.get(unit.id);
		units.push(conflict === undefined ? unit : { ...unit, structureConflict: conflict });
	}
	return {
		...syntax, status: "parsed",
		units: linkCodeUnits(units).sort((a, b) => a.startByte - b.startByte || a.endByte - b.endByte || a.id.localeCompare(b.id)),
		...(syntax.callSites && { callSites: syntax.callSites.map(call => {
			const ownerId = call.ownerId && mergedIds.get(call.ownerId);
			return ownerId ? { ...call, ownerId } : call;
		}) }),
	};
}

function matchDeclarations(syntax: SyntaxFileIndex["units"], semantic: readonly SymbolCodeUnit[]) {
	const anchors = syntax.flatMap((unit) => {
		const value = unit.syntax;
		if (value.hasErrors) return [];
		const range = value.nameRange ?? (value.body === undefined ? undefined
			: value.callable === true ? value.range : { ...value.range, endByte: value.body.startByte });
		return range === undefined ? [] : [{ unit, range }];
	});
	const index = new RangeIndex(anchors, (item) => item.range);
	const claims = new Map<string, number>();
	const matches = semantic.map(symbol => {
		const anchor = symbol.symbol.type === "document" ? symbol.symbol.selection : symbol.symbol.range;
		const candidates = [...index.intersecting(anchor)].filter(item => matchesAnchor(symbol.symbol, item.unit.syntax)).map(item => item.unit);
		for (const unit of candidates) claims.set(unit.id, (claims.get(unit.id) ?? 0) + 1);
		return { symbol, candidates };
	});
	return { matches, claims };
}

export function structureIssues(analysis: AnalyzedFileIndex): CodeStructureIssue[] {
	const issues: CodeStructureIssue[] = (analysis.parseErrors ?? []).map((range) => ({ path: analysis.path, kind: "parse", range }));
	for (const unit of analysis.units) {
		if (unit.structureConflict === undefined) continue;
		issues.push({ path: analysis.path, kind: unit.structureConflict, range: {
			startByte: unit.startByte, endByte: unit.endByte, startLine: unit.startLine, endLine: unit.endLine,
		} });
	}
	return issues;
}

function matchesAnchor(symbol: CodeSymbolStructure, syntax: CodeSyntaxStructure): boolean {
	const anchor = symbol.type === "document" ? symbol.selection : symbol.range;
	if (syntax.nameRange !== undefined) {
		return containsRange(anchor, syntax.nameRange) || containsRange(syntax.nameRange, anchor);
	}
	if (symbol.type !== "document" || syntax.body === undefined) return false;
	// TypeScript 服务的匿名回调 selectionRange 可以覆盖整个函数，而非仅声明头。
	if (syntax.callable === true && symbol.range.startByte === syntax.range.startByte && symbol.range.endByte === syntax.range.endByte) return true;
	return syntax.range.startByte <= anchor.startByte && anchor.endByte <= syntax.body.startByte;
}
