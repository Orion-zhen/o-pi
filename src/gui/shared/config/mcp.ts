import type { McpExposure } from "../../../harness/workspace/mcp/types.ts";
import type { ToolSelectionItem } from "../../../harness/tool-defaults/types.ts";

export interface McpConfigDocument {
	path: string;
	content: string | null;
}

export type GuiToolSelectionItem = ToolSelectionItem & {
	mcp?: true;
	mcpServer?: { name: string; tool: string; exposure: McpExposure };
};
