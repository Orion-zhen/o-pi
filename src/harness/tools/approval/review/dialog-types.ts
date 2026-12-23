import type { ApprovalDecision, ApprovalGateConfig, ApprovalRequest } from "../types.ts";

export interface GatePrompt {
	id: string;
	request: ApprovalRequest;
	decision: Extract<ApprovalDecision, { kind: "ask" }>;
	options: ApprovalOptions;
	review: ApprovalGateConfig["ai_review"];
	label?: string;
	timeout?: number;
}

export const ALLOW_ONCE = "Allow once";
export const ALLOW_SESSION = "Allow for session";
export const DENY = "Deny";
export const DENY_WITH_INSTRUCTION = "Deny with instruction";
export const APPROVAL_OPTIONS = [ALLOW_ONCE, ALLOW_SESSION, DENY, DENY_WITH_INSTRUCTION] as const;
export type ApprovalChoice = (typeof APPROVAL_OPTIONS)[number];
export type ApprovalOptions = readonly [ApprovalChoice, ...ApprovalChoice[]];

export type ApprovalVariable = { name: string } & ({ kind: "value"; value: string } | { kind: "hidden" | "unset" });

export interface ReviewOpinion { decision: "allow" | "deny"; reason: string }
export type ReviewState =
	| { kind: "running" }
	| { kind: "unavailable"; retryable: false }
	| { kind: "unavailable"; retryable: true; error: string }
	| ({ kind: "ready"; start: number; end: number | null } & ReviewOpinion);
