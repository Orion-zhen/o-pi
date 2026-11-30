import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { workspaceShells } from "../shell-tools/runtime/platform.ts";
import { saveUserToolDefaults } from "./config.ts";
import { toolEntries } from "./settings.ts";

export interface ToolDefaults {
	scope: "user" | "project";
	base: string[];
	entries: string[] | undefined;
	save?(tools: readonly string[]): Promise<string>;
}

export type LoadToolDefaults = (input: { pi: ExtensionAPI; ctx: ExtensionContext; active: string[]; noExtensions: boolean; readSettings: boolean }) => ToolDefaults | Promise<ToolDefaults>;

export const userToolDefaults: LoadToolDefaults = ({ pi, active }) => ({
	scope: "user", base: workspaceShells(process.platform)[0] === "bash" ? active : active.filter(name => name !== "bash"),
	get entries() { return toolEntries(pi.getSettings().defaultTools); }, save: saveUserToolDefaults,
});
