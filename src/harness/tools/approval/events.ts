export type ApprovalStatusEvent =
	| { type: "requested"; toolCallId: string; toolName: string }
	| { type: "resolved"; toolCallId: string; outcome: "approved" | "denied" };
