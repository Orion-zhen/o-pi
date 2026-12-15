import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { NestedToolCallRecord, TextContent } from "@earendil-works/pi-ai";
import type { SessionEntry } from "../harness/session/history/types.ts";
import type { SkillLoadDetails } from "../harness/context/skills/types.ts";
import type { ToolDetails } from "./tool-details.ts";

export interface MessageImage {
	type: "image";
	mimeType: string;
	imageId: string;
}
export type MessageContent = string | (TextContent | MessageImage)[];
export interface ToolOutput { content: unknown; details?: unknown }
export type ToolResultView = ToolOutput & ToolDetails & { facts: string; error: string; aborted: boolean };

export interface ToolOutputView { preview: ToolResultView; fullId?: string }

export type NestedCallView = Omit<NestedToolCallRecord, "arguments"> & { arguments?: unknown; output?: ToolOutputView };
export interface NestedCallsView {
	complete: boolean;
	calls: NestedCallView[];
}

type CustomMessage = Omit<Extract<AgentMessage, { role: "custom" }>, "content"> & { content: MessageContent };
export type ChatMessage =
	| Exclude<AgentMessage, { role: "user" | "custom" | "toolResult" }>
	| { role: "user"; content: MessageContent; timestamp: number | null }
	| (CustomMessage & ({ view: "raw" } | { view: "skill"; details: SkillLoadDetails }))
	| (Omit<Extract<AgentMessage, { role: "toolResult" }>, "content" | "details" | "nestedCalls"> & { output: ToolOutputView; nestedCalls?: NestedCallsView; pruned?: boolean });

export type StandaloneMessage = Exclude<ChatMessage, { role: "system" | "assistant" | "toolResult" }>;

/** 正文只存在于条目中。当前上下文和消息树均引用条目身份。 */
export interface HistoryEntry {
	id: string;
	parentId: string | null;
	type: SessionEntry["type"];
	timestamp: string;
	messages: ChatMessage[];
	label: string | undefined;
	contextEdit?: { targetId: string; omitted: boolean };
}

export type ToolState = "paused" | "preparing" | "pending" | "running" | "completed" | "failed" | "stopped" | "unavailable";
