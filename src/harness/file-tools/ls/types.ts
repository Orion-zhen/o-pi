import { Type, type Static } from "typebox";
import type { lsParameters } from "./schema.ts";

export type LsParams = Static<typeof lsParameters>;
export const lsEntrySchema = Type.Object({
	name: Type.String(), path: Type.String(), type: Type.Enum(["directory", "file", "symlink", "other"]),
	link_target: Type.Optional(Type.String()), ignored: Type.Optional(Type.Boolean()), ignore_source: Type.Optional(Type.String()),
});
const fields = { path: Type.String(), entries: Type.Array(lsEntrySchema) };
export const lsResultSchema = Type.Union([
	Type.Object({ ...fields, truncated: Type.Literal(false) }),
	Type.Object({ ...fields, truncated: Type.Literal(true), returned_entries: Type.Number(), total_entries: Type.Number(), continuation_hint: Type.String() }),
]);
export type LsEntry = Static<typeof lsEntrySchema>;
export type LsEntryType = LsEntry["type"];
export type LsSuccess = Static<typeof lsResultSchema>;
