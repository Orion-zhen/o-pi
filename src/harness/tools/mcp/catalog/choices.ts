import type { SessionEntry } from "../../../session/history/types.ts";
import type { DiscoveryNamespace } from "@earendil-works/pi-codemode/discovery";

export const MCP_TOOL_CHOICES = "gui-mcp-tools";
export const MCP_SERVER_CHOICES = "gui-mcp-servers";

/** 两种条目分别保存该叶节点的完整开关表。共享资源不属于某个服务。 */
export function readMcpChoices(branch: readonly SessionEntry[]) {
	let tools = new Map<string, boolean>(), servers = new Map<string, boolean>();
	for (const entry of branch) {
		if (entry.type !== "custom" || (entry.customType !== MCP_TOOL_CHOICES && entry.customType !== MCP_SERVER_CHOICES)) continue;
		const data: unknown = entry.data;
		if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
		const pairs = Object.entries(data);
		if (!pairs.every((pair): pair is [string, boolean] => typeof pair[1] === "boolean")) continue;
		if (entry.customType === MCP_TOOL_CHOICES) tools = new Map(pairs);
		else servers = new Map(pairs);
	}
	return { tools, servers };
}

export function mcpToolOwner(tool: { label: string; namespace?: DiscoveryNamespace }) {
	if (!tool.namespace?.name.startsWith("mcp__")) return;
	// 模型工具名可能经过清洗和截短，label 保留原始名称。
	const separator = tool.label.indexOf("/");
	return { name: tool.label.slice(0, separator), tool: tool.label.slice(separator + 1) };
}
