import type { ToolCall } from "@earendil-works/pi-ai";
import type { ChatMessage, NestedCallsView, ToolOutputView, ToolState } from "../../protocol/messages.ts";
import type { LiveTool } from "../../protocol/session-snapshot.ts";

export interface ToolActivity {
	id: string;
	name: string;
	args: unknown;
	state: ToolState;
	output: ToolOutputView | undefined;
	nestedCalls?: NestedCallsView | undefined;
	durationMs?: number | undefined;
}

/** 按调用 ID 关联进度和结果。结果提交前仍可显示已完成的并行调用。 */
export function toolActivities(messages: ChatMessage[], liveTools: LiveTool[]) {
	const calls = new Map<string, LiveTool & { pruned?: boolean }>(liveTools.map(tool => [tool.toolCallId, tool]));
	for (const message of messages) if (message.role === "toolResult") calls.set(message.toolCallId, message);
	return ({ id, name, arguments: args }: ToolCall, idle: ToolState) => {
		const call = calls.get(id);
		const state = !call ? idle : call.isError === undefined ? "running"
			: call.output.preview.interruption ?? (call.isError ? "failed" : "completed");
		const tool: ToolActivity = { id, name, args, state, output: call?.output, durationMs: call?.durationMs, nestedCalls: call?.nestedCalls };
		return { tool, pruned: call?.pruned === true };
	};
}

export function sameToolActivity(before: ToolActivity, after: ToolActivity): boolean {
	return before.id === after.id && before.name === after.name && before.state === after.state
		&& before.args === after.args && before.output === after.output && before.nestedCalls === after.nestedCalls && before.durationMs === after.durationMs;
}
