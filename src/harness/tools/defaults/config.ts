import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../workspace/config/loader.ts";
import { editUserConfig, type Preferences } from "../../workspace/config/preferences.ts";
import { mergeConfigValues } from "../../workspace/config/values.ts";
import { defaultShell, expandShell, isToolModifier, portableTools, resolveToolDefaults, savedToolEntries, toolEntries } from "./entries.ts";
import type { ToolPreferences } from "./types.ts";

type Settings = Preferences<ToolPreferences>;

export function toolPreset({ defaults, global }: Settings, platform: NodeJS.Platform, remote: boolean) {
	const shell = defaultShell(remote ? defaults.shell : global.shell, platform);
	const defaultTools = defaults.default_tools;
	return { shell, defaultTools, base: expandShell(defaultTools, shell) };
}

export function userToolEntries({ user, global }: Settings) {
	return user.default_tools && expandShell(user.default_tools, defaultShell(global.shell, process.platform));
}

export function localToolEntries(settings: Settings) {
	const user = userToolEntries(settings);
	const entries = settings.project.default_tools;
	if (!entries?.length) return user;
	const project = expandShell(entries, defaultShell(settings.global.shell, process.platform));
	if (!user || !project.every(isToolModifier)) return project;
	// 全局显式清空时，项目增量从空集开始计算。
	return user.length ? [...user, ...project] : savedToolEntries(resolveToolDefaults(user, project), project);
}

export function initialToolNames(settings: Settings, platform: NodeJS.Platform, remote: boolean) {
	const { base } = toolPreset(settings, platform, remote);
	return remote ? base : resolveToolDefaults(base, localToolEntries(settings));
}

export function saveUserToolDefaults(tools: readonly string[]) {
	const definition = CONFIG_DEFINITIONS.tools;
	const defaults = readDefaultJsoncConfigSync<ToolPreferences>(definition);
	editUserConfig(definition, defaults, current => {
		const { shell } = mergeConfigValues(defaults, current) as ToolPreferences;
		const entries = toolEntries(current.default_tools);
		const selected = portableTools(tools, entries, { shell: defaultShell(shell, process.platform), defaultTools: defaults.default_tools });
		return [[["default_tools"], savedToolEntries(selected, entries)]];
	});
}
