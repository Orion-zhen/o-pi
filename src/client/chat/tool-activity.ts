import type { NestedCallsView, ToolOutputView, ToolState } from "../../protocol/messages.ts";

export interface ToolActivity {
	id: string;
	name: string;
	args: unknown;
	state: ToolState;
	output: ToolOutputView | undefined;
	nestedCalls?: NestedCallsView | undefined;
	durationMs?: number | undefined;
}

export function sameToolActivity(before: ToolActivity, after: ToolActivity): boolean {
	return before.id === after.id && before.name === after.name && before.state === after.state
		&& before.args === after.args && before.output === after.output && before.nestedCalls === after.nestedCalls && before.durationMs === after.durationMs;
}
