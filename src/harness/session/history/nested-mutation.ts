export const NESTED_MUTATION_ENTRY = "opi.gui.nested-mutation";

export interface NestedMutation {
	toolCallId: string;
	toolName: "write" | "edit";
	diff: string;
}

/** SDK 的嵌套调用记录不保存结果。只为界面保留真实的写入差异。 */
export function nestedMutation(toolCallId: string, toolName: string, result: { content: unknown; details?: unknown }): NestedMutation | undefined {
	const { details } = result;
	if ((toolName !== "write" && toolName !== "edit") || !details || typeof details !== "object" || !("diff" in details) || typeof details.diff !== "string") return undefined;
	return { toolCallId, toolName, diff: details.diff };
}
