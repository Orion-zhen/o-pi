import type { Preferences } from "../../config/preferences.ts";
import { localToolEntries, saveUserToolDefaults } from "./config.ts";
import type { ToolPreferences } from "./types.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	readonly entries: string[] | undefined;
	save?(tools: readonly string[]): void | Promise<void>;
}

export type LoadToolDefaults = (input: {
	settings: Preferences<ToolPreferences>;
	trusted: boolean;
	ui: { notify(message: string, type: "error"): void };
}) => ToolDefaults | Promise<ToolDefaults>;

export const userToolDefaults: LoadToolDefaults = ({ settings }) => ({
	scope: "user",
	get entries() { return localToolEntries(settings); },
	save: tools => saveUserToolDefaults(settings, tools),
});
