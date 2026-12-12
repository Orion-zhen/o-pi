import type { CodeRelation, CodeRelationLocation } from "./types.ts";
import type { AnalyzedFileIndex, CodeNavigation, IndexedCodeUnit, QueryCodeUnit } from "../types.ts";
import { containsRange } from "../units/structure.ts";
import { declarationAnchor, matchesDeclaration } from "../units/declarations.ts";

/** 去重并保留同一调用点的多目标歧义。 */
export function normalizeRelationEvidence(relations: readonly CodeRelation[]): CodeRelation[] {
	const unique = [...new Map(relations.map((relation) => [JSON.stringify(relation), relation])).values()];
	const targets = new Map<string, Set<string>>();
	const siteKey = (site: CodeRelationLocation) => `${site.path}\0${site.range.startByte}\0${site.range.endByte}`;
	for (const relation of unique) {
		if (relation.kind !== "call" || relation.site === undefined) continue;
		const key = siteKey(relation.site);
		const values = targets.get(key) ?? new Set<string>();
		for (const target of relation.targets) values.add(target.key);
		targets.set(key, values);
	}
	return unique.map((relation) => relation.kind === "call" && relation.site !== undefined
		&& (targets.get(siteKey(relation.site))?.size ?? 0) > 1 ? { ...relation, ambiguous: true } : relation);
}

/** 只写入本次查询创建的单元，导航保持证据顺序。 */
export function applyRelationEvidence(analysis: AnalyzedFileIndex<QueryCodeUnit>, relations: readonly CodeRelation[]): void {
	if (relations.length === 0) return;
	const byId = new Map(analysis.units.map(unit => [unit.id, unit]));
	const byStart = new Map<number, QueryCodeUnit[]>();
	for (const unit of analysis.units) {
		for (const start of new Set([declarationAnchor(unit)?.startByte, unit.syntax?.range.startByte])) {
			if (start === undefined) continue;
			const bucket = byStart.get(start) ?? [];
			bucket.push(unit);
			byStart.set(start, bucket);
		}
	}
	const matching = (location: CodeRelationLocation): Set<QueryCodeUnit> => {
		const matches = new Set<QueryCodeUnit>();
		if (location.path !== analysis.path) return matches;
		const identified = location.unitId === undefined ? undefined : byId.get(location.unitId);
		if (identified !== undefined) matches.add(identified);
		for (const unit of byStart.get(location.range.startByte) ?? []) {
			if (matchesDeclaration(unit, location.range)) matches.add(unit);
		}
		return matches;
	};
	for (const relation of relations) {
		if (relation.kind === "reference") {
			for (const unit of matching(relation.target)) {
				if (!outsideUnit(relation.site, unit)) continue;
				if (unit.authority !== "called") unit.authority = "referenced";
				(unit.navigation ??= []).push(navigate("reference", "references", relation.site));
			}
			continue;
		}
		const caller = relation.caller ?? relation.site;
		if (caller === undefined) continue;
		const targets = relation.targets.flatMap((target) => target.status === "ok" && target.binding === "callable" ? [target.location] : []);
		const incoming = new Set(targets.flatMap((target) => [...matching(target)]));
		for (const unit of incoming) {
			if (!outsideUnit(caller, unit)) continue;
			if (!relation.ambiguous && relation.status === "ok") unit.authority = "called";
			if (relation.site !== undefined) (unit.navigation ??= []).push(navigate("caller", relation.source, relation.site, relation.ambiguous));
		}
		for (const unit of matching(caller)) {
			for (const target of targets) (unit.navigation ??= []).push(navigate("callee", relation.source, target, relation.ambiguous));
		}
	}
}

function outsideUnit(location: CodeRelationLocation, unit: IndexedCodeUnit): boolean {
	if (location.path !== unit.path) return true;
	if (location.unitId !== undefined) return location.unitId !== unit.id && !matchesDeclaration(unit, location.range);
	return !containsRange(unit, location.range);
}

function navigate(kind: CodeNavigation["kind"], source: CodeNavigation["source"], location: CodeRelationLocation, ambiguous = false): CodeNavigation {
	return { kind, source, path: location.path, line: location.line, column: location.column, ...(ambiguous ? { ambiguous: true } : {}) };
}
