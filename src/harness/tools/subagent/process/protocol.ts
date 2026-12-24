import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ContextUsage } from "../../../context/budget.ts";
import type { AgentSessionEvent, MessageUpdateEvent } from "../../../session/events.ts";
import type { RemoteTarget } from "../../../workspace/remote/connections/target.ts";
import type { ProcessRunInput } from "../types.ts";

export interface ChildTask extends Omit<ProcessRunInput, "timeoutMs" | "cwd"> {
	remote?: RemoteTarget;
	trusted?: boolean;
}

export type ChildTranscriptEvent = Extract<AgentSessionEvent, { type: "message_end" | "tool_execution_start" | "tool_execution_update" | "tool_execution_end" }>
	| { type: "message_start"; message: AssistantMessage }
	| { type: "context"; context: ContextUsage | null };

function delta(part: MessageUpdateEvent["assistantMessageEvent"]) {
	if (part.type === "toolcall_delta") return;
	if (part.type === "toolcall_start") {
		const call = part.partial.content[part.contentIndex];
		if (call?.type === "toolCall") return { type: part.type, contentIndex: part.contentIndex, id: call.id, toolName: call.name };
		return;
	}
	const { partial, ...change } = part;
	return change;
}

type ChildUpdate = {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: NonNullable<ReturnType<typeof delta>>;
};
export type ChildEvent = ChildTranscriptEvent | ChildUpdate;
export type ChildFrame = ChildEvent | { type: "paused"; checkpointId?: string };
export type ObservedChildEvent = ChildTranscriptEvent | (ChildUpdate & { message: AssistantMessage });

/** 流式更新只带增量。完整正文、工具结果和计费用量随消息结束发送一次。 */
export function childEvent(event: AgentSessionEvent): ChildEvent | undefined {
	switch (event.type) {
		case "message_start": return event.message.role === "assistant" ? { type: event.type, message: event.message } : undefined;
		case "message_end":
		case "tool_execution_start":
		case "tool_execution_update":
		case "tool_execution_end": return event;
		case "message_update": {
			const change = delta(event.assistantMessageEvent);
			if (change) return { type: event.type, usage: event.message.usage, assistantMessageEvent: change };
		}
	}
}
