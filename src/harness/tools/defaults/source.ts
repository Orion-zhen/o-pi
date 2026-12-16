import type { Preferences } from "../../config/preferences.ts";
import { localToolEntries, saveUserToolDefaults } from "./config.ts";
import type { ToolPreferences } from "./types.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	base: string[];
	readonly entries: string[] | undefined;
	save?(tools: readonly string[]): void | Promise<void>;
}

export interface ToolDefaultsContext {
	isProjectTrusted(): boolean;
	ui: { notify(message: string, type: "error"): void };
}

export type LoadToolDefaults = (input: {
	settings: Preferences<ToolPreferences>;
	ctx: ToolDefaultsContext;
	base: string[];
}) => ToolDefaults | Promise<ToolDefaults>;

export const userToolDefaults: LoadToolDefaults = ({ settings, base }) => ({
	scope: "user", base,
	get entries() { return localToolEntries(settings); },
	save: tools => saveUserToolDefaults(settings, tools),
});
