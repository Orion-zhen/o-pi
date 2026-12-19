import { Type, type Static } from "typebox";
import { sourceRange, structureIssue } from "../../../workspace/code-index/result-schema.ts";
import type { fileParameters } from "../schema.ts";

export type ReadParams = Static<typeof fileParameters.read>;

const fileFields = Type.Object({
	path: Type.String(), size_bytes: Type.Number(), version: Type.String(),
	skill_resource: Type.Optional(Type.Object({ skill: Type.String(), path: Type.String() })),
});
const visibility = Type.Union([
	Type.Object({ ignored: Type.Literal(true), ignore_source: Type.String() }),
	Type.Object({ ignored: Type.Optional(Type.Literal(false)), ignore_source: Type.Optional(Type.Never()) }),
]);
const image = Type.Object({ data: Type.String(), mime_type: Type.String() });
const hints = Type.Optional(Type.Array(Type.String()));

const symbol = Type.Object({ name: Type.String(), kind: Type.String(), line: Type.Number(), end_line: Type.Number() });
const structure = Type.Object({
	remaining_symbols: Type.Optional(Type.Array(symbol)), enclosing_symbol: Type.Optional(symbol),
	parse_errors: Type.Optional(Type.Array(sourceRange)), conflicts: Type.Optional(Type.Array(structureIssue)),
});
const segment = Type.Object({
	content: Type.String(), start_line: Type.Number(), end_line: Type.Number(), structure: Type.Optional(structure),
});
const readTextResultSchema = Type.Intersect([fileFields, visibility, Type.Object({
	segments: Type.Array(segment), total_lines: Type.Number(), encoding: Type.Literal("utf-8"),
	newline: Type.Enum(["lf", "crlf", "mixed", "none"]),
	bom: Type.Boolean(), truncated: Type.Boolean(),
	continuation: Type.Optional(Type.Object({ lines: Type.String() })),
})], { unevaluatedProperties: false });

const readImageResultSchema = Type.Intersect([fileFields, visibility, Type.Object({
	media_type: Type.Literal("image"), mime_type: Type.String(), content: Type.String(), image, hints,
})]);
const metadata = Type.Object({
	title: Type.Optional(Type.String()), author: Type.Optional(Type.String()), subject: Type.Optional(Type.String()),
	keywords: Type.Optional(Type.String()), creator: Type.Optional(Type.String()), producer: Type.Optional(Type.String()),
	creation_date: Type.Optional(Type.String()), modification_date: Type.Optional(Type.String()), pdf_version: Type.Optional(Type.String()),
});
const page = Type.Object({
	number: Type.Number(), label: Type.Optional(Type.String()), width_points: Type.Number(), height_points: Type.Number(),
	rotation: Type.Number(), image: Type.Object({ data: Type.String(), mime_type: Type.Literal("image/png") }),
});
const readPdfResultSchema = Type.Intersect([fileFields, visibility, Type.Object({
	media_type: Type.Literal("pdf"), mime_type: Type.Literal("application/pdf"),
	total_pages: Type.Number(), truncated: Type.Boolean(), continuation: Type.Optional(Type.Object({ pages: Type.String() })),
	metadata, pages: Type.Array(page),
})]);
export const readResultSchema = Type.Union([readTextResultSchema, readImageResultSchema, readPdfResultSchema]);

export type ReadStructureSummary = Static<typeof symbol>;
export type ReadStructureContext = Static<typeof structure>;
export type ReadTextSegment = Static<typeof segment>;
export type ReadSuccess = Static<typeof readTextResultSchema>;
export type ReadPdfPage = Static<typeof page>;
export type ReadPdfSuccess = Static<typeof readPdfResultSchema>;
export type ReadFileSuccess = Static<typeof readResultSchema>;
