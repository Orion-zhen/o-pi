import { join } from "node:path";
import type { AgentState, AgentTool } from "@earendil-works/pi-agent-core";
import type { SourceInfo } from "../../workspace/resources/source.ts";
import type { ToolDefinition } from "../../tools/discovery/directory.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { builtinSource } from "../../tools/discovery/builtin-source.ts";
import { scriptTool } from "../../tools/discovery/codemode.ts";
import { searchTool } from "../../tools/discovery/search-tool.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export interface BoundTool {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
	executor: AgentState["tools"][number];
}

export function bindDiscoveryTools(session: WorkspaceSession) {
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
		const tool = scriptTool(() => loadout.getAllTools(), (type, data) => session.appendEntry(type, data));
		const executor: AgentTool<typeof tool.parameters> = { ...tool, execute: (id, args, signal, update) =>
			tool.execute(id, args, signal, update, { tools: loadout.callable(), sessionManager, modelRegistry: session.modelRuntime.collection,
				executeTool: (name, input, options) => loadout.executeNestedToolCall(id, name, input, options) }) };
		tools.set(tool.name, { definition: tool, executor, sourceInfo: script });
	}
	return tools;
}
