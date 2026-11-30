import type { ExtensionContext, ToolInfo } from "@earendil-works/pi-coding-agent";

export const pendingMcpNamespaces = new WeakMap<ExtensionContext["sessionManager"], ReadonlySet<string>>();

type Tool = Pick<ToolInfo, "name" | "exposure">;

export function isSearchableTool(tool: Pick<ToolInfo, "exposure">): boolean {
	return tool.exposure === "codemode" || tool.exposure === "deferred";
}

export function needsToolSearch(tools: readonly Tool[], active: ReadonlySet<string>, session: ExtensionContext["sessionManager"] | undefined): boolean {
	if (active.has("codemode")) return false;
	if (session && pendingMcpNamespaces.get(session)?.size) return true;
	return tools.some((tool) => isSearchableTool(tool) && !active.has(tool.name));
}
