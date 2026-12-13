import type { LoadToolDefaults, ToolDefaults, ToolDefaultsContext } from "../../../tools/defaults/source.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";
import { expandShell, portableTools } from "../../../tools/defaults/entries.ts";

export function projectToolDefaults(workspace: RemoteWorkspace, trusted: (ctx: ToolDefaultsContext) => boolean): LoadToolDefaults {
	return async ({ ctx, base, preset }) => {
		let entries: string[] | undefined;
		const defaults: ToolDefaults = {
			scope: "project", base,
			get entries() { return entries && expandShell(entries, preset.shell); },
		};
		if (!trusted(ctx)) return defaults;
		try { entries = await workspace.readToolDefaults(); }
		catch (error) {
			ctx.ui.notify(`Could not load remote .pi/configs/tools.jsonc: ${error instanceof Error ? error.message : String(error)}`, "error");
			return defaults;
		}
		defaults.save = async tools => {
			entries = await workspace.saveToolDefaults(portableTools(tools, entries, preset));
		};
		return defaults;
	};
}
