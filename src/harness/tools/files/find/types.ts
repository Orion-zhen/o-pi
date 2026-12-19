import { Type, type Static } from "typebox";
import { scopeErrorSchema } from "../shared/errors.ts";
import { searchNavigationSchema } from "../shared/search-navigation.ts";
import type { fileParameters } from "../schema.ts";

export type FindParams = Static<typeof fileParameters.find>;
const match = Type.Object({ path: Type.String(), kind: Type.Enum(["file", "directory"]) });
export type FindMatch = Static<typeof match>;
export type FindScopeError = Static<typeof scopeErrorSchema>;
export interface FindEntry extends FindMatch {
	searchPath: string;
	scopeOrder: number;
}

export const findResultSchema = Type.Object({
	status: Type.Literal("success"), query: Type.String(), path: Type.String(), paths: Type.Array(Type.String()),
	glob: Type.Optional(Type.String()), scope_errors: Type.Optional(Type.Array(scopeErrorSchema)),
	total_candidates: Type.Number(), total_matches: Type.Number(), returned_matches: Type.Number(), matches: Type.Array(match),
	stats: Type.Object({ traversed_entries: Type.Number(), ignored_entries: Type.Number(), skipped_entries: Type.Number() }),
	truncated_by: Type.Array(Type.Enum(["depth_limit", "entry_limit", "result_limit"])), navigation: Type.Optional(searchNavigationSchema),
});
export type FindDetails = Static<typeof findResultSchema>;
