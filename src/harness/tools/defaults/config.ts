import { editUserConfig } from "../../session/settings/file.ts";
import type { ToolPreferences } from "../../session/settings/types.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync, userAgentConfigPath } from "../../workspace/config/loader.ts";
import { mergeConfigValues } from "../../workspace/config/values.ts";
import { defaultShell, savedToolEntries, toolEntries } from "./settings.ts";
import { portableTools } from "./selection.ts";

export async function saveUserToolDefaults(tools: readonly string[]): Promise<string> {
	const definition = CONFIG_DEFINITIONS.tools;
	const defaults = readDefaultJsoncConfigSync<ToolPreferences>(definition);
	editUserConfig(definition, defaults, current => {
		const { shell } = mergeConfigValues(defaults, current) as ToolPreferences;
		const entries = toolEntries(current.default_tools);
		const selected = portableTools(tools, entries, { shell: defaultShell(shell, process.platform), defaultTools: defaults.default_tools });
		return [[["default_tools"], savedToolEntries(selected, entries)]];
	});
	return userAgentConfigPath(definition);
}
