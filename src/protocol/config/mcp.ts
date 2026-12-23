import type { ToolSelectionItem as BuiltinToolSelectionItem } from "../../harness/tools/defaults/types.ts";
import type { McpToolSelectionItem } from "../../harness/tools/mcp/catalog/selection.ts";

export interface McpConfigDocument {
	path: string;
	content: string | null;
}

export type ToolSelectionItem =
	| (BuiltinToolSelectionItem & { mcp?: never; mcpServer?: never })
	| McpToolSelectionItem;
