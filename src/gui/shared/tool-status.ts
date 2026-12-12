import type { GuiSnapshot } from "./protocol/state.ts";

export function toolStatus({ tools, modelTools }: Pick<GuiSnapshot, "tools" | "modelTools">) {
	const codemode = modelTools.includes("codemode");
	const toolCount = codemode ? tools.filter(tool => tool.name !== "codemode"
		&& (tool.callable || tool.exposure === "model-only" && tool.enabled)).length : modelTools.length;
	const mcpEnabled = tools.some(tool => tool.mcp && tool.enabled);
	return { codemode, mcpEnabled, toolCount };
}
