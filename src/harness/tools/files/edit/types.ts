import { Type, type Static } from "typebox";
import { diagnosticsSchema } from "../../../workspace/lsp/diagnostics/schema.ts";
import type { EditAnchorCandidate, EditFormatCandidate } from "../shared/errors.ts";
import type { fileParameters } from "../schema.ts";

export type EditParams = Static<typeof fileParameters.edit>;
export type EditReplacement = EditParams["edits"][number];
export type EditNotFoundRecovery =
	| { kind: "dependent"; afterEditIndex: number }
	| { kind: "format"; candidate: EditFormatCandidate }
	| { kind: "anchors"; candidates: EditAnchorCandidate[] }
	| { kind: "none" };

export const editResultSchema = Type.Object({
	status: Type.Literal("applied"), path: Type.String(), replacements: Type.Number(), diff: Type.String(),
	old_version: Type.String(), new_version: Type.String(), old_size_bytes: Type.Number(), new_size_bytes: Type.Number(),
	firstChangedLine: Type.Optional(Type.Number()), lsp: Type.Optional(Type.Object({ diagnostics: Type.Optional(diagnosticsSchema) })),
});
export type EditSuccess = Static<typeof editResultSchema>;
