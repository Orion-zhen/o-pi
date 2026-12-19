import { Type, type Static } from "typebox";
import { diagnosticsSchema } from "../../../workspace/lsp/diagnostics/schema.ts";
import type { fileParameters } from "../schema.ts";

export type WriteParams = Static<typeof fileParameters.write>;
export const writeResultSchema = Type.Object({
	status: Type.Literal("written"), path: Type.String(), bytes: Type.Number(), diff: Type.String(),
	action: Type.Enum(["create", "modify"]), before_version: Type.Optional(Type.String()), after_version: Type.String(),
	before_size_bytes: Type.Optional(Type.Number()), after_size_bytes: Type.Number(), firstChangedLine: Type.Optional(Type.Number()),
	lsp: Type.Optional(Type.Object({ diagnostics: Type.Optional(diagnosticsSchema) })),
});
export type WriteSuccess = Static<typeof writeResultSchema>;
