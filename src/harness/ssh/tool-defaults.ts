import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_TOOL_NAMES } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
import { isMcpToolName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/mcp-servers.js";
import { workspaceShells } from "../shell-tools/runtime/platform.ts";
import type { LoadToolDefaults, ToolDefaults } from "../tool-defaults/source.ts";
import type { SshWorkspace } from "./workspace.ts";

export function projectToolDefaults(workspace: SshWorkspace, trusted: (ctx: ExtensionContext) => boolean): LoadToolDefaults {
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
					return `${workspace.host}:${workspace.paths.join(workspace.root, ".pi", "settings.json")}`;
				};
			} catch (error) { ctx.ui.notify(`Could not load SSH .pi/settings.json: ${error instanceof Error ? error.message : String(error)}`, "error"); }
		}
		return defaults;
	};
}
