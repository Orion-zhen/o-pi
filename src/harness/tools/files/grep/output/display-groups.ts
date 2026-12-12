import type { GrepRegion } from "../types.ts";

type GroupKey = Pick<GrepRegion, "kind" | "path" | "query_match" | "matched_by">;

/** 仅合并相邻且匹配依据相同的文本区域，保留检索顺序。 */
export function* groupDisplayRegions<T extends GroupKey>(regions: readonly T[]): Generator<[T, ...T[]]> {
	let group: [T, ...T[]] | undefined;
	for (const region of regions) {
		if (group && sameTextGroup(group[0], region)) {
			group.push(region);
		} else {
			if (group) yield group;
			group = [region];
		}
	}
	if (group) yield group;
}

function sameTextGroup(left: GroupKey, right: GroupKey): boolean {
	return left.kind === "text" && right.kind === "text" && left.path === right.path
		&& left.query_match === right.query_match && left.matched_by.join("\0") === right.matched_by.join("\0");
}
