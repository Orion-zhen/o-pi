import type { McpExposure } from "../../../harness/tools/mcp/types.ts";
import type { ToolSelectionItem } from "../../../harness/tools/defaults/types.ts";

export interface McpConfigDocument {
	path: string;
	content: string | null;
}

export type GuiToolSelectionItem = ToolSelectionItem & {
	mcp?: true;
	mcpServer?: { name: string; tool: string; exposure: McpExposure };
};
