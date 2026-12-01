import { Check } from "typebox/value";
import { isReadFileSuccess } from "../../file-tools/read/guards.ts";
import { lsResultSchema } from "../../file-tools/ls/types.ts";
import { findResultSchema } from "../../file-tools/find/types.ts";
import { grepResultSchema } from "../../file-tools/grep/types.ts";
import { writeResultSchema } from "../../file-tools/write/types.ts";
import { editResultSchema } from "../../file-tools/edit/types.ts";
import { isPlainRecord } from "../../file-tools/pi/guards.ts";
import { failureSchema } from "../../file-tools/shared/errors.ts";
import type { FileDetails } from "../../file-tools/pi/calls.ts";
import type { ToolOutcome } from "../../file-tools/shared/result.ts";

const guards: { [K in keyof FileDetails]: (value: unknown) => value is FileDetails[K] } = {
	read: isReadFileSuccess,
	ls: value => Check(lsResultSchema, value),
	find: value => Check(findResultSchema, value),
	grep: value => Check(grepResultSchema, value),
	write: value => Check(writeResultSchema, value),
	edit: value => Check(editResultSchema, value),
};

export function fileResult<K extends keyof FileDetails>(name: K, value: unknown): ToolOutcome<FileDetails[K]> {
	if (isPlainRecord(value) && value.status === "failed") {
		if (Check(failureSchema, value)) return value;
	} else if (guards[name](value)) return value;
	throw new Error(`Invalid remote ${name} result`);
}
