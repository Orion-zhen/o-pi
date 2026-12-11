import { join } from "node:path";
import type { AgentState, AgentTool } from "@earendil-works/pi-agent-core";
import type { SourceInfo, ToolDefinition, ToolInfo, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getAgentDir } from "../../session/paths.ts";
import { builtinSource } from "../../tool-loadout/builtin-source.ts";
import { ScriptDirectory, scriptTool } from "../../tool-loadout/codemode.ts";
import { searchTool } from "../../tool-loadout/search-tool.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

export interface BoundTool {
	definition: Omit<ToolDefinition, keyof ToolRenderers> & ToolRenderers;
	sourceInfo: SourceInfo;
	executor: AgentState["tools"][number];
}

export function bindDiscoveryTools(session: WorkspaceSession, directory: ScriptDirectory) {
	const { settingsManager, sessionManager, cwd, loadout } = session;
	const user = settingsManager.getGlobalSettings().extensions ?? [], project = settingsManager.getProjectSettings().extensions ?? [];
	const source = (name: string) => builtinSource(name, user, project, getAgentDir(), join(cwd, ".pi"));
	const tools = new Map<string, BoundTool>();
	const search = source("tool-search");
	if (search) {
		const tool = searchTool({ getAllTools: () => loadout.getAllTools(), getActiveTools: () => loadout.getActiveToolNames(),
			setActiveTools: names => loadout.setActiveToolsByName(names) }, () => sessionManager);
		tools.set(tool.name, { definition: tool, executor: tool, sourceInfo: search });
	}
	const script = source("codemode");
	if (script) {
		const tool = scriptTool(directory, () => loadout.getAllTools(), (type, data) => session.appendEntry(type, data));
		const executor: AgentTool<typeof tool.parameters> = { ...tool, execute: (id, args, signal, update) =>
			tool.execute(id, args, signal, update, { tools: loadout.callable(), sessionManager, modelRegistry: session.modelRuntime.collection,
				executeTool: (name, input, options) => loadout.executeNestedToolCall(id, name, input, options) }) };
		tools.set(tool.name, { definition: tool, executor, sourceInfo: script });
	}
	return tools;
}

// 保留不可用项的展示信息，不为它创建本机执行器。
export const unavailablePowerShell: ToolInfo = {
	name: "powershell", exposure: "direct", sourceInfo: { path: "builtin:powershell", source: "builtin", scope: "temporary", origin: "top-level" },
	description: "Execute a PowerShell command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.",
	promptGuidelines: ["You can inspect PI_* environment variables for current model and session details."],
	parameters: Type.Object({ command: Type.String({ description: "Shell command to execute" }), timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })) }),
	outputSchema: Type.Object({ output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }), truncated: Type.Boolean(),
		full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
		full_output_error: Type.Optional(Type.String({ description: "Why the full output could not be saved, when truncated and saving failed" })),
		exit_code: Type.Number(), wall_time_seconds: Type.Number(),
	}),
};
