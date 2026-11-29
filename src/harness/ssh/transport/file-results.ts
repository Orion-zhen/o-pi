import { isReadFileSuccess } from "../../file-tools/read/guards.ts";
import { isLsSuccess } from "../../file-tools/ls/guards.ts";
import { isFindDetails } from "../../file-tools/find/guards.ts";
import { isWriteSuccess } from "../../file-tools/write/guards.ts";
import { isEditSuccess } from "../../file-tools/edit/guards.ts";
import { isFailedDetails, isGrepSuccess } from "../../file-tools/pi/guards.ts";
import type { FileDetails } from "../../file-tools/pi/calls.ts";
import type { ToolOutcome } from "../../file-tools/shared/result.ts";

const guards: { [K in keyof FileDetails]: (value: unknown) => value is FileDetails[K] } = {
	read: isReadFileSuccess, ls: isLsSuccess, find: isFindDetails,
	grep: isGrepSuccess, write: isWriteSuccess, edit: isEditSuccess,
};
export function fileResult<K extends keyof FileDetails>(name: K, value: unknown): ToolOutcome<FileDetails[K]> {
	if (isFailedDetails(value) || guards[name](value)) return value;
	throw new Error(`Invalid remote ${name} result`);
}
