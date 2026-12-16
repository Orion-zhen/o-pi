import type { Preferences } from "../../config/preferences.ts";
import { manualToolNames, resolveToolDefaults } from "./entries.ts";
import type { ToolPreferences } from "./types.ts";

type Settings = Preferences<ToolPreferences>;

export function localToolEntries(settings: Settings) {
	const project = settings.project.default_tools;
	return project?.length ? project : settings.user.default_tools;
}

export function initialToolNames(settings: Settings, remote: boolean) {
	return resolveToolDefaults(settings.defaults.default_tools, remote ? undefined : localToolEntries(settings));
}

export function saveUserToolDefaults(settings: Settings, tools: readonly string[]) {
	settings.save([[["default_tools"], manualToolNames(tools)]]);
}
