export const NESTED_MUTATION_ENTRY = "opi.gui.nested-mutation";

export interface NestedMutation {
	toolCallId: string;
	toolName: "write" | "edit";
	diff: string;
}

/** 嵌套调用记录不包含结果。单独保存写入差异供历史回放，避免进入模型上下文。 */
export function nestedMutation(toolCallId: string, toolName: string, result: { content: unknown; details?: unknown }): NestedMutation | undefined {
	const { details } = result;
	if ((toolName !== "write" && toolName !== "edit") || !details || typeof details !== "object" || !("diff" in details) || typeof details.diff !== "string") return undefined;
	return { toolCallId, toolName, diff: details.diff };
}
