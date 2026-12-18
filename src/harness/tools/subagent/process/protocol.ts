import type { Usage } from "@earendil-works/pi-ai";
import type { ContextUsage } from "../../../context/budget.ts";
import type { AgentSessionEvent } from "../../../session/events.ts";
import type { RemoteTarget } from "../../../workspace/remote/connections/target.ts";
import type { ProcessRunInput } from "../types.ts";

export interface ChildTask extends Omit<ProcessRunInput, "timeoutMs" | "cwd"> {
	remote?: RemoteTarget;
	trusted?: boolean;
}

type TranscriptEvent = Extract<AgentSessionEvent, { type: "message_start" | "message_end" | "tool_execution_start" | "tool_execution_update" | "tool_execution_end" }>;

function delta(event: Extract<AgentSessionEvent, { type: "message_update" }>) {
	const part = event.assistantMessageEvent;
	if (!("partial" in part) || part.type === "start" || part.type === "toolcall_delta") return;
	if (part.type === "toolcall_start") {
		const call = part.partial.content[part.contentIndex];
		if (call?.type === "toolCall") return { type: part.type, contentIndex: part.contentIndex, id: call.id, toolName: call.name };
		return;
	}
	const { partial, ...change } = part;
	return change;
}

export type ChildFrame = ChildEvent | { type: "paused"; checkpointId?: string };
export type ChildEvent = TranscriptEvent | { type: "context"; context: ContextUsage | null } | {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: NonNullable<ReturnType<typeof delta>>;
};

/** 流式更新只带增量。完整正文、工具结果和计费用量随消息结束发送一次。 */
export function childEvent(event: AgentSessionEvent): ChildEvent | undefined {
	switch (event.type) {
		case "message_start": return event.message.role === "assistant" ? event : undefined;
		case "message_end":
		case "tool_execution_start":
		case "tool_execution_update":
		case "tool_execution_end": return event;
		case "message_update": {
			const change = delta(event);
			if (change && event.message.role === "assistant") return { type: event.type, usage: event.message.usage, assistantMessageEvent: change };
		}
	}
}
