import type { ToolResultView } from "./types.ts";

export function toolFacts(tool: { name: string; args: unknown; output: ToolResultView | undefined }): string {
	const args = tool.args;
	if (tool.name === "read" && typeof args === "object" && args !== null) {
		if ("lines" in args && typeof args.lines === "string") return `行 ${args.lines}`;
		if ("pages" in args && typeof args.pages === "string") return `页 ${args.pages}`;
	}
	return tool.output?.facts ?? "";
}
