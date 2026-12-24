import type { LoadToolDefaults, ToolDefaults } from "../../../tools/defaults/source.ts";
import type { RemoteWorkspace } from "../../../workspace/remote/workspace.ts";

export function projectToolDefaults(workspace: RemoteWorkspace): LoadToolDefaults {
	return async ({ trusted, ui }) => {
		let entries: string[] | undefined;
		const defaults: ToolDefaults = {
			scope: "project",
			get entries() { return entries; },
		};
		if (!trusted) return defaults;
		try { entries = await workspace.readToolDefaults(); }
		catch (error) {
			ui.notify(`Could not load remote .pi/configs/tools.jsonc: ${error instanceof Error ? error.message : String(error)}`, "error");
			return defaults;
		}
		defaults.save = async tools => {
			entries = await workspace.saveToolDefaults(tools);
		};
		return defaults;
	};
}
