import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../config/loader.ts";
import { editUserConfig, type Preferences } from "../../config/preferences.ts";
import { isToolModifier, resolveToolDefaults, savedToolEntries, toolEntries } from "./entries.ts";
import type { ToolPreferences } from "./types.ts";

type Settings = Preferences<ToolPreferences>;

export function localToolEntries(settings: Settings) {
	const user = settings.user.default_tools;
	const project = settings.project.default_tools;
	if (!project?.length) return user;
	if (!user || !project.every(isToolModifier)) return project;
	// 全局显式清空时，项目增量从空集开始计算。
	return user.length ? [...user, ...project] : savedToolEntries(resolveToolDefaults(user, project), project);
}

export function initialToolNames(settings: Settings, remote: boolean) {
	return resolveToolDefaults(settings.defaults.default_tools, remote ? undefined : localToolEntries(settings));
}

export function saveUserToolDefaults(tools: readonly string[]) {
	const definition = CONFIG_DEFINITIONS.tools;
	const defaults = readDefaultJsoncConfigSync<ToolPreferences>(definition);
	editUserConfig(definition, defaults, current => [
		[["default_tools"], savedToolEntries(tools, toolEntries(current.default_tools))],
	]);
}
