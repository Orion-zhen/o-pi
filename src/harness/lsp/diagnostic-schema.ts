import { Type, type Static } from "typebox";

const severity = Type.Enum(["error", "warning", "information", "hint"]);
const baseline = Type.Enum(["known", "unknown"]);
const item = Type.Object({
	severity, line: Type.Number(), column: Type.Number(), message: Type.String(),
	hint: Type.Optional(Type.String()), change: Type.Optional(Type.Enum(["new", "existing"])),
	code: Type.Optional(Type.String()), source: Type.Optional(Type.String()),
});
const related = Type.Object({ path: Type.String(), baseline, items: Type.Array(item) });
export const diagnosticsSchema = Type.Object({
	status: Type.Enum(["clean", "warnings", "errors", "unavailable", "timeout"]),
	file_errors: Type.Number(), file_warnings: Type.Number(), baseline, items: Type.Array(item),
	related: Type.Optional(Type.Array(related)),
});
export type LspSeverityName = Static<typeof severity>;
export type LspDiagnosticItem = Static<typeof item>;
export type LspRelatedDiagnostics = Static<typeof related>;
export type LspDiagnosticsSummary = Static<typeof diagnosticsSchema>;
