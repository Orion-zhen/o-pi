import type { AgentEvent, AgentMessage, AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { CompactionResult } from "../context/compaction/compact.ts";
import type { SessionEntry } from "./history/types.ts";
import { EventEmitter } from "node:events";

export function createSessionEvents() {
	const emitter = new EventEmitter();
	return { emit: (name: string, value: unknown) => { emitter.emit(name, value); }, on(name: string, handler: (value: unknown) => void) {
		emitter.on(name, handler);
		return () => { emitter.off(name, handler); };
	} };
}

export interface SessionStartEvent {
	type: "session_start";
	reason: "startup" | "reload" | "new" | "resume" | "fork";
	previousSessionFile?: string;
}

type WithParentToolCallId<E> = E extends {
	type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
}
	? E & { parentToolCallId?: string }
	: E;

export type AgentSessionEvent =
	| WithParentToolCallId<Exclude<AgentEvent, { type: "agent_end" }>>
	| {
			type: "agent_end";
			messages: AgentMessage[];
			willRetry: boolean;
	  }
	| { type: "agent_settled"; aborted: boolean }
	| {
			type: "queue_update";
			steering: readonly string[];
			followUp: readonly string[];
	  }
	| { type: "cache_warming_changed" }
	| { type: "branch_summary_start" }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "entry_appended"; entry: SessionEntry }
	| { type: "session_info_changed"; name: string | undefined }
	| { type: "thinking_level_changed"; level: ThinkingLevel }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "summarization_retry_scheduled";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" }
	| {
			type: "summarization_retry_attempt_start";
			source: "compaction";
			reason: "manual" | "threshold" | "overflow";
	  }
	| { type: "summarization_retry_finished" }
	| { type: "bash_execution_update"; id?: string; delta: string };

export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

export type EventBus = ReturnType<typeof createSessionEvents>;
export type MessageEndEvent = Extract<AgentSessionEvent, { type: "message_end" }>;
export type MessageUpdateEvent = Extract<AgentSessionEvent, { type: "message_update" }>;
export type AgentSettledEvent = Extract<AgentSessionEvent, { type: "agent_settled" }>;
export type ToolExecutionStartEvent = Extract<AgentSessionEvent, { type: "tool_execution_start" }>;
export type ToolExecutionUpdateEvent = Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
export type ToolExecutionEndEvent = Extract<AgentSessionEvent, { type: "tool_execution_end" }>;
export interface TurnStartEvent { type: "turn_start"; turnIndex: number; timestamp: number }
export interface SessionShutdownEvent { type: "session_shutdown"; reason: "reload" | "quit" }
export interface ToolCallEvent {
	type: "tool_call";
	toolName: string;
	toolCallId: string;
	parentToolCallId?: string;
	input: Record<string, unknown>;
}
export type ToolResultEvent = Omit<ToolCallEvent, "type"> & AgentToolResult<unknown> & { type: "tool_result"; isError: boolean };
