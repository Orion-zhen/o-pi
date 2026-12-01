import { Type } from "typebox";

export const analysisStatus = Type.Enum(["ok", "unsupported", "unavailable", "timeout", "skipped"]);
export const analysisCoverage = Type.Object({ path: Type.String(), symbols: analysisStatus, workspaceSymbols: Type.Optional(analysisStatus) });
export const relationStatus = Type.Object({
	incomingCalls: analysisStatus, outgoingCalls: analysisStatus, references: analysisStatus, definitions: analysisStatus, validation: analysisStatus,
});
export const codeNavigation = Type.Object({
	kind: Type.Enum(["caller", "callee", "reference"]), source: Type.Enum(["hierarchy", "definition", "references"]),
	ambiguous: Type.Optional(Type.Literal(true)), path: Type.String(), line: Type.Number(), column: Type.Number(),
});
export const sourceRange = Type.Object({ startLine: Type.Number(), endLine: Type.Number(), startByte: Type.Number(), endByte: Type.Number() });
export const structureIssue = Type.Object({ path: Type.String(), kind: Type.Enum(["parse", "range", "ambiguous"]), range: sourceRange });
