import type { GateContext } from "../../session/tools/context.ts";
import { saveUserToolDefaults } from "./config.ts";
import type { ToolPresetConfig } from "./selection.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	base: string[];
	entries: string[] | undefined;
	save?(tools: readonly string[]): Promise<string>;
}

export type ToolDefaultsContext = Pick<GateContext, "cwd" | "isProjectTrusted"> & { ui: Pick<GateContext["ui"], "notify"> };

export type LoadToolDefaults = (input: {
	readDefaultTools(): string[] | undefined;
	ctx: ToolDefaultsContext;
	preset: ToolPresetConfig;
	base: string[];
}) => ToolDefaults | Promise<ToolDefaults>;

export const userToolDefaults: LoadToolDefaults = ({ readDefaultTools, base }) => ({
	scope: "user", base,
	get entries() { return readDefaultTools(); }, save: saveUserToolDefaults,
});
