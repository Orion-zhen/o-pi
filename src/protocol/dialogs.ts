import type { ApprovalVariable, ApprovalChoice, ReviewState } from "../harness/tools/approval/review/dialog-types.ts";
import type { targetApprovalDetails } from "../harness/tools/approval/presentation.ts";
import type { ApprovalUnit } from "../harness/tools/approval/types.ts";

export interface ShellApprovalDetails {
	shell: "bash" | "powershell";
	environment: ApprovalVariable[];
	cwd: string;
	command: string;
	items: { action: ApprovalUnit["action"]; kind: ApprovalUnit["target"]["kind"]; target: string; reason: string }[];
}
export interface DialogOption<T extends string = string> { label: string; value: T }
export const RETRY_APPROVAL_REVIEW = "Retry review";
type ApprovalStage = { kind: "choose"; review?: ReviewState } | { kind: "instruction"; token: string };
export type SudoStage = { kind: "waiting" } | { kind: "prompting"; token: string; account: string; retry: boolean } | { kind: "submitted"; account: string };
export type ApprovalContent = { title: string; options: readonly DialogOption<ApprovalChoice>[] } & (
	| { kind: "toolApproval"; stage: ApprovalStage; approval: ReturnType<typeof targetApprovalDetails>; reason: string }
	| { kind: "shellApproval"; approval: ShellApprovalDetails; stage: ApprovalStage | SudoStage }
);
export type DialogContent = ApprovalContent | { title: string } & (
	| { kind: "select"; options: readonly DialogOption[] }
	| { kind: "input" | "secret"; initial: string; placeholder: string }
);
export type SessionDialog<T extends DialogContent = DialogContent> = T & { id: string; deadline: number | null };
export interface SessionNotice {
	id: string;
	type: "info" | "warning" | "error";
	text: string;
	/** 到达时时间线已有条目数，用于内联插入位置。 */
	anchor: number;
}
