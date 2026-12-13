import type { LoadToolDefaults, ToolDefaults } from "../../../tools/defaults/source.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";

export function projectToolDefaults(workspace: RemoteWorkspace): LoadToolDefaults {
	return async ({ ctx, base }) => {
		let entries: string[] | undefined;
		const defaults: ToolDefaults = {
			scope: "project", base,
			get entries() { return entries; },
		};
		if (!ctx.isProjectTrusted()) return defaults;
		try { entries = await workspace.readToolDefaults(); }
		catch (error) {
			ctx.ui.notify(`Could not load remote .pi/configs/tools.jsonc: ${error instanceof Error ? error.message : String(error)}`, "error");
			return defaults;
		}
		defaults.save = async tools => {
			entries = await workspace.saveToolDefaults(tools);
		};
		return defaults;
	};
}
