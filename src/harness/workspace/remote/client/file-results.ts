import { Check } from "typebox/value";
import { isReadFileSuccess } from "../../../tools/files/read/guards.ts";
import { lsResultSchema } from "../../../tools/files/ls/types.ts";
import { findResultSchema } from "../../../tools/files/find/types.ts";
import { grepResultSchema } from "../../../tools/files/grep/types.ts";
import { writeResultSchema } from "../../../tools/files/write/types.ts";
import { editResultSchema } from "../../../tools/files/edit/types.ts";
import { isRecord } from "../../../platform/record.ts";
import { failureSchema } from "../../../tools/files/shared/errors.ts";
import type { FileDetails } from "../../../tools/files/workspace/calls.ts";
import type { ToolOutcome } from "../../../tools/files/shared/result.ts";

const guards: { [K in keyof FileDetails]: (value: unknown) => value is FileDetails[K] } = {
	read: isReadFileSuccess,
	ls: value => Check(lsResultSchema, value),
	find: value => Check(findResultSchema, value),
	grep: value => Check(grepResultSchema, value),
	write: value => Check(writeResultSchema, value),
	edit: value => Check(editResultSchema, value),
};

export function fileResult<K extends keyof FileDetails>(name: K, value: unknown): ToolOutcome<FileDetails[K]> {
	if (isRecord(value) && value.status === "failed") {
		if (Check(failureSchema, value)) return value;
	} else if (guards[name](value)) return value;
	throw new Error(`Invalid remote ${name} result`);
}
