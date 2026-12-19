import type { Static } from "typebox";
import { Check } from "typebox/value";
import { editResultSchema } from "../edit/types.ts";
import { findResultSchema } from "../find/types.ts";
import { grepResultSchema } from "../grep/types.ts";
import { readResultSchema } from "../read/types.ts";
import { writeResultSchema } from "../write/types.ts";
import type { fileParameters } from "../schema.ts";
import { failureSchema } from "../shared/errors.ts";
import type { ToolOutcome } from "../shared/result.ts";
import { isRecord } from "../../../platform/record.ts";

type FileToolName = keyof typeof fileParameters;
const results = {
	find: findResultSchema, grep: grepResultSchema, read: readResultSchema, write: writeResultSchema, edit: editResultSchema,
} satisfies Record<FileToolName, object>;

export type FileCall = { [K in FileToolName]: [K, Static<typeof fileParameters[K]>] }[FileToolName];
export type FileDetails = { [K in FileToolName]: Static<typeof results[K]> };
export type FileOutcome<C extends FileCall> = ToolOutcome<FileDetails[C[0]]>;

function isSuccess<K extends FileToolName>(name: K, value: unknown): value is FileDetails[K] {
	return Check(results[name], value);
}

export function fileResult<K extends FileToolName>(name: K, value: unknown): ToolOutcome<FileDetails[K]> {
	if (isRecord(value) && value.status === "failed") {
		if (Check(failureSchema, value)) return value;
	} else if (isSuccess(name, value)) return value;
	throw new Error(`Invalid remote ${name} result`);
}
