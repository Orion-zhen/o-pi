import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { NestedToolCallRecord, TextContent } from "@earendil-works/pi-ai";
import type { SessionEntry } from "../../../harness/session/history/types.ts";
import type { SkillLoadDetails } from "../../../harness/context/skills/types.ts";
import type { ToolDetails } from "./tool-details.ts";

export interface GuiImage {
	type: "image";
	mimeType: string;
	imageId: string;
}
export type GuiContent = string | (TextContent | GuiImage)[];
export interface ToolOutput { content: unknown; details?: unknown }
export type GuiToolResult = ToolOutput & ToolDetails & { facts: string; error: string; aborted: boolean };

export interface GuiToolOutput { preview: GuiToolResult; fullId?: string }

export type GuiNestedCall = Omit<NestedToolCallRecord, "arguments"> & { arguments?: unknown; output?: GuiToolOutput };
export interface GuiNestedCalls {
	complete: boolean;
	calls: GuiNestedCall[];
}

type CustomMessage = Omit<Extract<AgentMessage, { role: "custom" }>, "content"> & { content: GuiContent };
export type GuiMessage =
	| Exclude<AgentMessage, { role: "user" | "custom" | "toolResult" }>
	| { role: "user"; content: GuiContent; timestamp: number | null }
	| (CustomMessage & ({ view: "raw" } | { view: "skill"; details: SkillLoadDetails }))
	| (Omit<Extract<AgentMessage, { role: "toolResult" }>, "content" | "details" | "nestedCalls"> & { output: GuiToolOutput; nestedCalls?: GuiNestedCalls });

export type GuiStandaloneMessage = Exclude<GuiMessage, { role: "system" | "assistant" | "toolResult" }>;

/** 正文只存在于条目中。当前上下文和消息树均引用条目身份。 */
export interface GuiEntry {
	id: string;
	parentId: string | null;
	type: SessionEntry["type"];
	timestamp: string;
	messages: GuiMessage[];
	label: string | undefined;
	prunedToolCallIds?: string[];
}

export type ToolState = "preparing" | "pending" | "running" | "completed" | "failed" | "stopped" | "unavailable";
