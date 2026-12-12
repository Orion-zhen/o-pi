import type { LoadToolDefaults, ToolDefaults, ToolDefaultsContext } from "../../../tools/defaults/source.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { expandShell } from "../../../tools/defaults/settings.ts";
import { portableTools } from "../../../tools/defaults/selection.ts";

export function projectToolDefaults(workspace: RemoteWorkspace, trusted: (ctx: ToolDefaultsContext) => boolean): LoadToolDefaults {
	return async ({ ctx, base, preset }) => {
		const defaults: ToolDefaults = { scope: "project", base, entries: undefined };
		if (trusted(ctx)) {
			try {
				let entries = await workspace.readToolDefaults();
				defaults.entries = entries && expandShell(entries, preset.shell);
				defaults.save = async tools => {
					entries = await workspace.saveToolDefaults(portableTools(tools, entries, preset));
					defaults.entries = expandShell(entries, preset.shell);
					return `${workspace.target.authority}:${workspace.paths.join(workspace.root, ".pi", "configs", "tools.jsonc")}`;
				};
			} catch (error) { ctx.ui.notify(`Could not load remote .pi/configs/tools.jsonc: ${error instanceof Error ? error.message : String(error)}`, "error"); }
		}
		return defaults;
	};
}
