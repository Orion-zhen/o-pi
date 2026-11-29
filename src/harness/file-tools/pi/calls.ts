import type { EditParams, EditSuccess } from "../edit/types.ts";
import type { FindDetails, FindParams } from "../find/types.ts";
import type { GrepParams, GrepSuccess } from "../grep/types.ts";
import type { LsParams, LsSuccess } from "../ls/types.ts";
import type { ReadFileSuccess, ReadParams } from "../read/types.ts";
import type { WriteParams, WriteSuccess } from "../write/types.ts";
import type { ToolOutcome } from "../shared/result.ts";

export type FileCall = ["ls", LsParams] | ["find", FindParams] | ["grep", GrepParams]
	| ["read", ReadParams] | ["write", WriteParams] | ["edit", EditParams];
export interface FileDetails {
	ls: LsSuccess;
	find: FindDetails;
	grep: GrepSuccess;
	read: ReadFileSuccess;
	write: WriteSuccess;
	edit: EditSuccess;
}
export type FileOutcome<C extends FileCall> = ToolOutcome<FileDetails[C[0]]>;
