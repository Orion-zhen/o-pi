import type { AgentEvent, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { SessionEntry } from "./history/types.ts";

export interface SessionStartEvent {
	type: "session_start";
	reason: "startup" | "reload" | "new" | "resume" | "fork";
	previousSessionFile?: string;
}

export interface MessageUpdateEvent {
	type: "message_update";
	message: AssistantMessage;
	assistantMessageEvent: Extract<AssistantMessageEvent, { contentIndex: number }>;
}

export type AgentLoopEvent = Exclude<AgentEvent, { type: "message_update" }> | MessageUpdateEvent;

type WithParentToolCallId<E> = E extends {
	type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
}
	? E & { parentToolCallId?: string }
	: E;

export type AgentSessionEvent =
	| WithParentToolCallId<AgentLoopEvent>
	| { type: "agent_settled"; aborted: boolean }
	| { type: "queue_update" }
	| { type: "cache_warming_changed" }
	| { type: "branch_summary_start" }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "entry_appended"; entry: SessionEntry }
	| { type: "session_info_changed" }
	| { type: "thinking_level_changed" }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			aborted: boolean;
			errorMessage?: string;
	  }
	| { type: "auto_retry_start" }
	| { type: "auto_retry_end" }
	| { type: "summarization_retry_scheduled" }
	| { type: "summarization_retry_attempt_start" }
	| { type: "summarization_retry_finished" }
	| { type: "bash_execution_start"; command: string }
	| { type: "bash_execution_update"; delta: string }
	| { type: "bash_execution_end" };

export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

export type MessageEndEvent = Extract<AgentSessionEvent, { type: "message_end" }>;
export type AgentSettledEvent = Extract<AgentSessionEvent, { type: "agent_settled" }>;
export type ToolExecutionStartEvent = Extract<AgentSessionEvent, { type: "tool_execution_start" }>;
export type ToolExecutionUpdateEvent = Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
export type ToolExecutionEndEvent = Extract<AgentSessionEvent, { type: "tool_execution_end" }>;
export interface TurnStartEvent { type: "turn_start"; turnIndex: number; timestamp: number }
export interface ToolCallEvent {
	type: "tool_call";
	toolName: string;
	toolCallId: string;
	parentToolCallId?: string;
	input: Record<string, unknown>;
}
export type ToolResultEvent = Omit<ToolCallEvent, "type"> & AgentToolResult<unknown> & { type: "tool_result"; isError: boolean };
