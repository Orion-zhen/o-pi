export type OPetEvent =
	| { type: "agent_started" }
	| { type: "turn_started" }
	| { type: "thinking_started" }
	| { type: "reply_started" }
	| { type: "reply_finished" }
	| { type: "tool_observed"; toolName: string }
	| { type: "tool_started"; toolCallId: string; toolName: string }
	| { type: "tool_progressed"; toolCallId: string }
	| { type: "tool_finished"; toolCallId: string; outcome: "success" | "error" }
	| { type: "approval_requested"; toolCallId: string; toolName: string }
	| { type: "approval_resolved"; toolCallId: string; outcome: "approved" | "denied" }
	| { type: "agent_settled"; outcome: "success" | "error" | "aborted"; durationMs: number };

type OPetClientMessage =
	| { type: "hello"; clientId: string; sessionId: string }
	| { type: "event"; event: OPetEvent }
	| { type: "goodbye" };

export function serializeOPetMessage(message: OPetClientMessage): string {
	return `${JSON.stringify(message)}\n`;
}
