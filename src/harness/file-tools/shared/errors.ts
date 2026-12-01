import { Type, type Static } from "typebox";

const fields = {
	message: Type.String(), path: Type.Optional(Type.String()), next: Type.Optional(Type.String()),
	edit_index: Type.Optional(Type.Number()), expected: Type.Optional(Type.String()), actual: Type.Optional(Type.String()),
};
const basicError = Type.Object({
	...fields,
	code: Type.Enum([
		"FILE_NOT_FOUND", "PATH_NOT_FOUND", "NOT_A_FILE", "NOT_A_DIRECTORY", "PROTECTED_PATH", "ACCESS_DENIED",
		"CONFIG_ERROR", "INVALID_PATH", "INVALID_OPERATION", "READ_REQUIRED", "STALE_READ", "OVERLAPPING_REPLACEMENTS",
		"ENCODING_UNSUPPORTED", "BINARY_FILE_UNSUPPORTED", "OUTPUT_LIMIT_EXCEEDED", "OPERATION_ABORTED", "INVALID_REGEX",
	]),
	details: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type BasicFileError = Static<typeof basicError>;
export const scopeErrorSchema = Type.Object({ path: Type.String(), error: basicError });

const oldText = Type.Object({ line: Type.Number(), old: Type.String() });
const matchHint = Type.Object({ ...oldText.properties, new: Type.String() });
const anchor = Type.Object({ line: Type.Number(), text: Type.String() });
export type EditFormatCandidate = Static<typeof oldText>;
export type EditMatchHint = Static<typeof matchHint>;
export type EditAnchorCandidate = Static<typeof anchor>;

const singleError = Type.Union([
	basicError,
	Type.Object({ ...fields, code: Type.Literal("OLD_TEXT_NOT_UNIQUE"), details: Type.Object({
		matches: Type.Number(), shown: Type.Number(), hints: Type.Array(matchHint),
	}) }),
	Type.Object({ ...fields, code: Type.Literal("OLD_TEXT_NOT_FOUND"), details: Type.Optional(Type.Union([
		Type.Object({ reason: Type.Literal("dependent_edit"), after_edit_index: Type.Number() }),
		Type.Object({ reason: Type.Literal("format_drift"), candidates: Type.Array(oldText) }),
		Type.Object({ reason: Type.Literal("anchor_candidates"), shown: Type.Number(), candidates: Type.Array(anchor) }),
	])) }),
]);
export type FileToolError = Static<typeof singleError>;

const validationError = Type.Object({
	...fields, code: Type.Literal("EDIT_VALIDATION_FAILED"), errors: Type.Array(singleError),
	details: Type.Object({ total_errors: Type.Number(), shown_errors: Type.Number() }),
});
export const failureSchema = Type.Object({ status: Type.Literal("failed"), error: Type.Union([singleError, validationError]) });
export type FailedResult = Static<typeof failureSchema>;
