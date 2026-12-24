import type { Askpass } from "../../shell/runtime/askpass.ts";
import { ALLOW_ONCE, ALLOW_SESSION, type ReviewOpinion } from "../review/dialog-types.ts";

type Approved = { kind: "approved"; askpass?: Askpass };
export type ApprovalOutcome = Approved | { kind: "blocked"; reason: string };
export type ApprovalAnswer = Approved | { kind: "ai-denied"; reason: string } | { kind: "remember" } | { kind: "denied"; instruction?: string | undefined };

export function answerForReview({ decision, reason }: ReviewOpinion): ApprovalAnswer {
	return decision === "allow" ? { kind: "approved" } : { kind: "ai-denied", reason };
}

export function answerForChoice(choice: string | undefined): ApprovalAnswer {
	if (choice === ALLOW_ONCE) return { kind: "approved" };
	if (choice === ALLOW_SESSION) return { kind: "remember" };
	return { kind: "denied" };
}
