import { DEFAULT_TOOL_NAMES } from "../../tool-defaults/selection.ts";
import { isMcpToolName } from "../../workspace/mcp.ts";
import { workspaceShells } from "../../shell-tools/runtime/platform.ts";
import type { LoadToolDefaults, ToolDefaults, ToolDefaultsContext } from "../../tool-defaults/source.ts";
import type { RemoteWorkspace } from "../workspace.ts";

export function projectToolDefaults(workspace: RemoteWorkspace, trusted: (ctx: ToolDefaultsContext) => boolean): LoadToolDefaults {
	return async ({ ctx, active, noExtensions, readSettings }) => {
		const [shell] = workspaceShells(workspace.platform);
		const base = DEFAULT_TOOL_NAMES.map(name => name === "bash" ? shell : name);
		if (!noExtensions) base.push("ls", "find", "grep", "skill", "webfetch", "websearch", "tool_search");
		base.push(...active.filter(isMcpToolName));
		const defaults: ToolDefaults = { scope: "project", base, entries: undefined };
		if (readSettings && trusted(ctx)) {
			try {
				defaults.entries = await workspace.readToolDefaults();
				defaults.save = async tools => {
					defaults.entries = await workspace.saveToolDefaults(tools);
					return `${workspace.target.authority}:${workspace.paths.join(workspace.root, ".pi", "settings.json")}`;
				};
			} catch (error) { ctx.ui.notify(`Could not load remote .pi/settings.json: ${error instanceof Error ? error.message : String(error)}`, "error"); }
		}
		return defaults;
	};
}
