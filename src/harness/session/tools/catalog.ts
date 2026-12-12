import { join, relative } from "node:path";
import { minimatch } from "minimatch";
import type { AgentState } from "@earendil-works/pi-agent-core";
import type { ToolInfo } from "../../tools/discovery/directory.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { scriptTool } from "../../tools/discovery/codemode.ts";
import { searchTool } from "../../tools/discovery/search-tool.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export type BoundTool = AgentState["tools"][number] & ToolInfo;

export function builtinEnabled({ settingsManager, cwd }: WorkspaceSession, name: string): boolean {
	const path = `builtin:${name}`;
	const user = settingsManager.tools.global.extensions;
	const project = settingsManager.tools.project.extensions ?? [];
	function matches(entry: string, base: string) {
		const target = entry.slice(1).replaceAll("\\", "/").replace(/^\.\//, "");
		const rel = relative(base, path).replaceAll("\\", "/");
		return entry[0] === "!" ? minimatch(path, target) || minimatch(rel, target) : (entry[0] === "+" || entry[0] === "-") && (target === path || target === rel);
	}
	const override = project.findLast(entry => matches(entry, join(cwd, ".pi")));
	if (override) return override[0] === "+";
	const userDir = getAgentDir();
	if (user.some(e => e[0] === "-" && matches(e, userDir))) return false;
	return user.some(e => e[0] === "+" && matches(e, userDir)) || !user.some(e => e[0] === "!" && matches(e, userDir));
}

export function bindDiscoveryTools(session: WorkspaceSession) {
	const { sessionManager, loadout } = session;
	const tools = new Map<string, BoundTool>();
	if (builtinEnabled(session, "tool-search")) {
		const tool = searchTool(loadout);
		tools.set(tool.name, tool);
	}
	if (builtinEnabled(session, "codemode")) {
		const tool = scriptTool(id => ({
			config: session.settingsManager.tools.value.codemode, sessionManager, modelRegistry: session.modelRuntime.collection,
			get tools() { return loadout.callable(); },
			get pending() { return session.mcp.current?.pendingNamespaces() ?? []; },
			appendEntry: (type, data) => session.appendEntry(type, data),
			executeTool: (target, args, signal) => loadout.nestedToolCalls.execute(id, target, args, signal),
		}));
		tools.set(tool.name, tool);
	}
	return tools;
}
