import { isRecord } from "../../../platform/record.ts";
import type { SessionEntry } from "../../../session/history/types.ts";

export const MCP_TOOL_CHOICES = "gui-mcp-tools";
export const MCP_SERVER_CHOICES = "gui-mcp-servers";

function readSwitches(data: unknown) {
	if (!isRecord(data)) return;
	const entries = Object.entries(data);
	if (entries.every((pair): pair is [string, boolean] => typeof pair[1] === "boolean")) return new Map(entries);
}

/** 每条记录都是完整快照，分别找到最近的有效记录即可。 */
export function readMcpChoices(branch: readonly SessionEntry[]) {
	let tools: Map<string, boolean> | undefined;
	let servers: Map<string, boolean> | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry?.type !== "custom") continue;
		if (entry.customType === MCP_TOOL_CHOICES) tools ??= readSwitches(entry.data);
		if (entry.customType === MCP_SERVER_CHOICES) servers ??= readSwitches(entry.data);
		if (tools && servers) break;
	}
	return { tools: tools ?? new Map<string, boolean>(), servers: servers ?? new Map<string, boolean>() };
}
