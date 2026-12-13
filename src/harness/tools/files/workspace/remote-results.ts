import { Check } from "typebox/value";
import { isReadFileSuccess } from "../read/guards.ts";
import { findResultSchema } from "../find/types.ts";
import { grepResultSchema } from "../grep/types.ts";
import { writeResultSchema } from "../write/types.ts";
import { editResultSchema } from "../edit/types.ts";
import { isRecord } from "../../../platform/record.ts";
import { failureSchema } from "../shared/errors.ts";
import type { FileDetails } from "./calls.ts";
import type { ToolOutcome } from "../shared/result.ts";

const guards: { [K in keyof FileDetails]: (value: unknown) => value is FileDetails[K] } = {
	read: isReadFileSuccess,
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
