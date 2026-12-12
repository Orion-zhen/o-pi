import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "./types.ts";

export type EventBus = ReturnType<typeof import("../events.ts").createSessionEvents>;
export type MessageEndEvent = Extract<AgentSessionEvent, { type: "message_end" }>;
export type MessageUpdateEvent = Extract<AgentSessionEvent, { type: "message_update" }>;
export type AgentSettledEvent = Extract<AgentSessionEvent, { type: "agent_settled" }>;
export type ToolExecutionStartEvent = Extract<AgentSessionEvent, { type: "tool_execution_start" }>;
export type ToolExecutionUpdateEvent = Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
export type ToolExecutionEndEvent = Extract<AgentSessionEvent, { type: "tool_execution_end" }>;
export type { SessionStartEvent } from "./types.ts";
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
export interface UsageRecorder {
	appendUsage(data: { kind: string; provider: string; model: string; usage: Usage; note?: string }): void;
}
export interface EntryWriter {
	appendEntry(type: string, data: unknown): void;
}
export type ApprovalPort = UsageRecorder & { events: EventBus };
export type SubagentPort = ApprovalPort & { getActiveTools(): string[]; getAllTools(): { name: string }[]; getThinkingLevel(): ThinkingLevel };
export type ContextUsage = NonNullable<ReturnType<import("./recovery.ts").SessionRecovery["getContextUsage"]>>;
