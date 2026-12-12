import { codeUnitSymbol, enclosingCodeSymbol } from "../../../../workspace/code-index/units/context.ts";
import type { GrepCodeUnit } from "./syntax.ts";

/** 匿名范围与具名归属分开，展示上下文不冒充符号或声明。 */
export function codeRegionMetadata(
	unit: GrepCodeUnit,
	units: ReadonlyMap<string, GrepCodeUnit>,
) {
	const symbol = codeUnitSymbol(unit);
	const enclosing = symbol === undefined ? enclosingCodeSymbol(unit, units) : undefined;
	const context = symbol === undefined ? unit.syntax?.context : undefined;
	return {
		id: unit.id,
		path: unit.path,
		kind: unit.kind,
		startLine: unit.startLine,
		endLine: unit.endLine,
		startByte: unit.startByte,
		endByte: unit.endByte,
		authority: unit.authority ?? "defined" as const,
		...(unit.relationStatus && { relationStatus: unit.relationStatus }),
		...(symbol === undefined ? {} : { symbol }),
		...(symbol === undefined || unit.qualifiedName === undefined ? {} : { qualifiedSymbol: unit.qualifiedName }),
		...(enclosing === undefined ? {} : { enclosingSymbol: enclosing }),
		...(context === undefined ? {} : { context }),
		...(unit.signature === undefined ? {} : { declaration: unit.signature }),
		...(unit.declarationEndByte === undefined ? {} : { declarationEndByte: unit.declarationEndByte }),
	};
}
