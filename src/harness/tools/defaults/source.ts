import type { Preferences } from "../../workspace/config/preferences.ts";
import { localToolEntries, saveUserToolDefaults } from "./config.ts";
import type { ToolPresetConfig } from "./entries.ts";
import type { ToolPreferences } from "./types.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	base: string[];
	readonly entries: string[] | undefined;
	save?(tools: readonly string[]): void | Promise<void>;
}

export interface ToolDefaultsContext {
	cwd: string;
	isProjectTrusted(): boolean;
	ui: { notify(message: string, type: "error"): void };
}

export type LoadToolDefaults = (input: {
	settings: Preferences<ToolPreferences>;
	ctx: ToolDefaultsContext;
	preset: ToolPresetConfig;
	base: string[];
}) => ToolDefaults | Promise<ToolDefaults>;

export const userToolDefaults: LoadToolDefaults = ({ settings, base }) => ({
	scope: "user", base,
	get entries() { return localToolEntries(settings); }, save: saveUserToolDefaults,
});
